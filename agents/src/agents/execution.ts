/**
 * Execution Agent — a near-pure tool user. It decrypts the sealed intent (it is a recipient),
 * and reveals + executes ATOMICALLY in a single vault call, so the plaintext trade is never
 * visible in the mempool before it lands. It then pays the Settlement Agent through HSP.
 */
import { decodeEventLog, formatUnits, type Hex } from "viem";
import { abi } from "../chain.js";
import { openJson } from "../crypto/envelope.js";
import type { Intent } from "../crypto/poseidon.js";
import { log, Mutex, type Ctx, type MandateTracker } from "./context.js";
import type { Proposal } from "./signal.js";
import type { PaymentReceipt } from "../bus.js";
import { CFG } from "../config.js";

/** vault + governor + router + token errors, so every refusal decodes to a name */
const EXEC_ABI = () => [
  ...abi("AgentVault"),
  ...[abi("RiskGovernor"), abi("MockSwapRouter"), abi("MockERC20")].flat().filter((x) => (x as { type: string }).type === "error"),
];

const REASONS: Record<string, string> = {
  RevealMismatch: "reveal does not open the approved commitment",
  PositionTooLarge: "trade exceeds the NAV position cap",
  SlippageTooLoose: "limit price is looser than the live-quote slippage floor",
  InsufficientOutput: "market moved past the sealed limit price",
  ERC20InsufficientBalance: "vault does not hold enough of the input token",
  CooldownActive: "cooldown between trades still running",
  DrawdownBreached: "trade would breach the daily drawdown breaker",
  TooManyTrades: "daily trade limit reached",
  SystemPaused: "governor paused by guardian",
  MandateExpired: "mandate expired",
  BadStatus: "mandate is not in the Approved state",
};

export interface Execution {
  txHash: Hex;
  amountOut: bigint;
  navAfter: bigint;
  executionHash: Hex;
  gasUsed: bigint;
  feeReceipt: PaymentReceipt;
}

export class ExecutionAgent {
  private lock = new Mutex(); // the vault enforces a cooldown — serialise executions
  constructor(private ctx: Ctx, private tracker: MandateTracker) {}

  private get me() {
    return this.ctx.ids.execution;
  }

  async execute(p: Proposal, tamper?: "reveal"): Promise<Execution | null> {
    return this.lock.run(async () => {
      const { ctx } = this;
      this.tracker.update(p.mandateId, "executing");
      try {
        const raw = openJson<Record<string, string>>(p.envelope, this.me.enc);
        const intent: Intent = { tokenIn: raw.tokenIn as Hex, tokenOut: raw.tokenOut as Hex, amountIn: BigInt(raw.amountIn), minAmountOut: BigInt(raw.minAmountOut), salt: BigInt(raw.salt) };
        if (tamper === "reveal") intent.amountIn = intent.amountIn * 2n; // demo: a compromised executor tries to upsize

        // wait out the on-chain cooldown instead of burning gas on a revert
        const pol = (await ctx.pc.readContract({ address: ctx.target.governor, abi: abi("RiskGovernor"), functionName: "policy" })) as { cooldownSeconds: number };
        const last = (await ctx.pc.readContract({ address: ctx.target.vault, abi: abi("AgentVault"), functionName: "lastTradeAt" })) as bigint;
        const now = (await ctx.pc.getBlock()).timestamp;
        const ready = last + BigInt(pol.cooldownSeconds);
        if (last > 0n && now < ready) await new Promise((r) => setTimeout(r, Number(ready - now) * 1000 + 400));

        const block = await ctx.pc.getBlock();
        const args = [p.mandateId, intent, ctx.dep.contracts.router, [intent.tokenIn, intent.tokenOut], block.timestamp + 300n] as const;
        // simulate first: precise revert reason, zero gas wasted on failure
        await ctx.pc.simulateContract({ address: ctx.target.vault, abi: EXEC_ABI(), functionName: "executeSwap", args, account: this.me.wallet.account });
        const txHash = await this.me.wallet.writeContract({
          address: ctx.target.vault, abi: abi("AgentVault"), functionName: "executeSwap", args, account: this.me.wallet.account, chain: this.me.wallet.chain,
        });
        const rc = await ctx.pc.waitForTransactionReceipt({ hash: txHash });
        if (rc.status !== "success") throw new Error("executeSwap reverted");
        let amountOut = 0n, navAfter = 0n, executionHash = "0x" as Hex;
        for (const l of rc.logs) {
          try {
            const ev = decodeEventLog({ abi: abi("AgentVault"), data: l.data, topics: l.topics }) as unknown as { eventName: string; args: Record<string, unknown> };
            if (ev.eventName === "SwapExecuted") {
              amountOut = ev.args.amountOut as bigint;
              navAfter = ev.args.navAfter as bigint;
              executionHash = ev.args.executionHash as Hex;
            }
          } catch { /* governor events */ }
        }
        const m = ctx.market;
        const tin = ctx.dep.tokens[m.symbolOf(intent.tokenIn)];
        const tout = ctx.dep.tokens[m.symbolOf(intent.tokenOut)];
        this.tracker.update(p.mandateId, "executed", {
          txs: { execute: txHash },
          pair: `${tin.symbol}→${tout.symbol}`,
          amountIn: formatUnits(intent.amountIn, tin.decimals),
          amountOut: formatUnits(amountOut, tout.decimals),
        });
        log(ctx.bus, "execution", "success", `revealed & executed ${formatUnits(intent.amountIn, tin.decimals)} ${tin.symbol} → ${formatUnits(amountOut, tout.decimals)} ${tout.symbol} (gas ${rc.gasUsed})`);

        const feeReceipt = await ctx.pay.pay({
          from: "execution", fromWallet: this.me.wallet, fromStealth: this.me.stealth, to: "settlement",
          toMeta: ctx.ids.settlement.stealth.keys.metaAddress, usd: CFG.feeSettlement, memo: "Settlement fee", mandateId: p.mandateId, bus: ctx.bus,
        });
        return { txHash, amountOut, navAfter, executionHash, gasUsed: rc.gasUsed, feeReceipt };
      } catch (e) {
        const msg = (e as { shortMessage?: string; message: string }).shortMessage ?? (e as Error).message;
        const raw = String((e as Error).message);
        const code = Object.keys(REASONS).find((k) => raw.includes(k));
        const reason = code ? `${code} — ${REASONS[code]}` : undefined;
        this.tracker.update(p.mandateId, "failed", { note: `vault refused execution${reason ? `: ${reason}` : ""}` });
        log(ctx.bus, "execution", code ? "warn" : "error", reason ? `execution refused: ${reason}` : `execution failed: ${msg.slice(0, 160)}`);
        return null;
      }
    });
  }
}
