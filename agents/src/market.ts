/**
 * Market data: on-chain pool reserves → spot, TWAP, EWMA volatility, z-score, depth.
 * Reads are batched through viem multicall-style JSON-RPC batching (one round trip per tick).
 */
import { formatUnits, parseUnits, type Address, type PublicClient } from "viem";
import { abi, type Deployment, type Wallet } from "./chain.js";
import type { MarketTick } from "./bus.js";

export interface AssetStats {
  symbol: string;
  address: Address;
  decimals: number;
  price: number;
  twap: number;
  vol: number; // EWMA of absolute log returns
  z: number; // (price - twap) / (twap * max(vol, ε))
  depthUsd: number; // base-side reserve
  history: number[];
}

export class MarketFeed {
  readonly assets = new Map<string, AssetStats>();
  private readonly window: number;

  constructor(private pc: PublicClient, private dep: Deployment, window = 30) {
    this.window = window;
    for (const [sym, t] of Object.entries(dep.tokens)) {
      if (sym === "USDC") continue;
      this.assets.set(sym, { symbol: sym, address: t.address, decimals: t.decimals, price: 0, twap: 0, vol: 0, z: 0, depthUsd: 0, history: [] });
    }
  }

  get base() {
    return this.dep.tokens.USDC;
  }

  async tick(): Promise<MarketTick> {
    const router = this.dep.contracts.router;
    const entries = [...this.assets.values()];
    const reserves = await Promise.all(
      entries.map((a) =>
        this.pc.readContract({ address: router, abi: abi("MockSwapRouter"), functionName: "getReserves", args: [this.base.address, a.address] }) as Promise<[bigint, bigint]>,
      ),
    );
    entries.forEach((a, i) => {
      const [rBase, rAsset] = reserves[i];
      const baseF = Number(formatUnits(rBase, this.base.decimals));
      const assetF = Number(formatUnits(rAsset, a.decimals));
      const p = assetF > 0 ? baseF / assetF : 0;
      const prev = a.price;
      a.price = p;
      a.depthUsd = baseF;
      a.history.push(p);
      if (a.history.length > this.window) a.history.shift();
      a.twap = a.history.reduce((s, x) => s + x, 0) / a.history.length;
      if (prev > 0 && p > 0) {
        const r = Math.abs(Math.log(p / prev));
        a.vol = a.vol === 0 ? r : 0.9 * a.vol + 0.1 * r;
      }
      const sigma = Math.max(a.vol, 0.0015);
      a.z = a.twap > 0 ? (p - a.twap) / (a.twap * sigma) : 0;
    });
    const out: MarketTick = { ts: Date.now(), prices: {}, twap: {}, vol: {}, z: {} };
    for (const a of entries) {
      out.prices[a.symbol] = a.price;
      out.twap[a.symbol] = a.twap;
      out.vol[a.symbol] = a.vol;
      out.z[a.symbol] = a.z;
    }
    return out;
  }

  async quote(amountIn: bigint, path: Address[]): Promise<bigint> {
    const out = (await this.pc.readContract({ address: this.dep.contracts.router, abi: abi("MockSwapRouter"), functionName: "getAmountsOut", args: [amountIn, path] })) as bigint[];
    return out[out.length - 1];
  }

  symbolOf(addr: Address): string {
    for (const [s, t] of Object.entries(this.dep.tokens)) if (t.address.toLowerCase() === addr.toLowerCase()) return s;
    return addr.slice(0, 8);
  }

  snapshot() {
    return [...this.assets.values()].map((a) => ({
      symbol: a.symbol, price: +a.price.toPrecision(6), twap: +a.twap.toPrecision(6), volPct: +(a.vol * 100).toFixed(3), z: +a.z.toFixed(2), depthUsd: Math.round(a.depthUsd),
    }));
  }
}

/**
 * Noise trader (sandbox only): random-walk order flow with occasional shocks so the agents
 * have real signals to trade and the risk engine has real volatility to price.
 */
export class NoiseTrader {
  private running = false;
  constructor(private w: Wallet, private pc: PublicClient, private dep: Deployment) {}

  async init() {
    for (const t of Object.values(this.dep.tokens)) {
      const allowance = (await this.pc.readContract({ address: t.address, abi: abi("MockERC20"), functionName: "allowance", args: [this.w.account.address, this.dep.contracts.router] })) as bigint;
      if (allowance < 2n ** 200n) {
        const h = await this.w.writeContract({ address: t.address, abi: abi("MockERC20"), functionName: "approve", args: [this.dep.contracts.router, 2n ** 256n - 1n], account: this.w.account, chain: this.w.chain });
        await this.pc.waitForTransactionReceipt({ hash: h });
      }
    }
  }

  async step(shock = false) {
    if (this.running) return;
    this.running = true;
    try {
      const syms = Object.keys(this.dep.tokens).filter((s) => s !== "USDC");
      const sym = syms[Math.floor(Math.random() * syms.length)];
      const asset = this.dep.tokens[sym];
      const base = this.dep.tokens.USDC;
      const buy = Math.random() < 0.5;
      // normal flow ≈ 0.03–0.3% price impact on $2–3M pools; shocks ≈ 2–5%
      const usd = shock ? 60_000 + Math.random() * 90_000 : 800 + Math.random() * 6_500;
      let amountIn: bigint;
      let path: Address[];
      if (buy) {
        amountIn = parseUnits(usd.toFixed(2), base.decimals);
        path = [base.address, asset.address];
      } else {
        const [rB, rA] = (await this.pc.readContract({ address: this.dep.contracts.router, abi: abi("MockSwapRouter"), functionName: "getReserves", args: [base.address, asset.address] })) as [bigint, bigint];
        amountIn = (rA * parseUnits(usd.toFixed(2), base.decimals)) / rB;
        path = [asset.address, base.address];
      }
      const h = await this.w.writeContract({
        address: this.dep.contracts.router, abi: abi("MockSwapRouter"), functionName: "swapExactTokensForTokens",
        args: [amountIn, 0n, path, this.w.account.address, (await this.pc.getBlock()).timestamp + 600n], account: this.w.account, chain: this.w.chain,
      });
      await this.pc.waitForTransactionReceipt({ hash: h });
    } finally {
      this.running = false;
    }
  }
}
