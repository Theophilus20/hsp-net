/**
 * Chain access: artifact loading, viem clients with per-agent nonce management, and a
 * deterministic deployer used for local, HSK testnet (133) and HSK mainnet (177).
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import {
  createPublicClient, createWalletClient, http, fallback, parseUnits, parseEther, keccak256, toBytes, getAddress, parseEventLogs,
  type Abi, type Address, type Hex, type PublicClient, type WalletClient, type Chain, type Transport, type Account,
} from "viem";
import { privateKeyToAccount, mnemonicToAccount, nonceManager } from "viem/accounts";
import { CFG, PATHS, chainFor, rpcsFor, DEFAULT_POLICY, type NetworkName } from "./config.js";
import type { PolicyTree } from "./crypto/poseidon.js";

export type Wallet = WalletClient<Transport, Chain, Account>;

const ARTIFACT_FILES: Record<string, string> = {
  AgentRegistry: "contracts/AgentRegistry.sol/AgentRegistry.json",
  RiskGovernor: "contracts/RiskGovernor.sol/RiskGovernor.json",
  AgentVault: "contracts/AgentVault.sol/AgentVault.json",
  StealthAnnouncer: "contracts/StealthAnnouncer.sol/StealthAnnouncer.json",
  PolicyVerifier: "contracts/verifiers/PolicyVerifier.sol/PolicyVerifier.json",
  VaultFactory: "contracts/VaultFactory.sol/VaultFactory.json",
  GovernorDeployer: "contracts/VaultFactory.sol/GovernorDeployer.json",
  VaultDeployer: "contracts/VaultFactory.sol/VaultDeployer.json",
  MockERC20: "contracts/mocks/MockTokens.sol/MockERC20.json",
  MockUSDC3009: "contracts/mocks/MockTokens.sol/MockUSDC3009.json",
  MockSwapRouter: "contracts/mocks/MockSwapRouter.sol/MockSwapRouter.json",
  PoseidonT3: "poseidon-solidity/PoseidonT3.sol/PoseidonT3.json",
  PoseidonT6: "poseidon-solidity/PoseidonT6.sol/PoseidonT6.json",
};

const cache = new Map<string, { abi: Abi; bytecode: Hex }>();
export function artifact(name: keyof typeof ARTIFACT_FILES | string) {
  if (!cache.has(name)) {
    const f = resolve(PATHS.artifacts, ARTIFACT_FILES[name]);
    if (!existsSync(f)) throw new Error(`artifact ${name} missing — run "npm run build" in contracts/`);
    const j = JSON.parse(readFileSync(f, "utf8"));
    cache.set(name, { abi: j.abi, bytecode: j.bytecode });
  }
  return cache.get(name)!;
}
export const abi = (name: string) => artifact(name).abi;

export interface Deployment {
  network: NetworkName;
  chainId: number;
  deployedAt: string;
  block: string;
  contracts: Record<string, Address>;
  tokens: Record<string, { address: Address; decimals: number; symbol: string }>;
  agents: Record<string, Address>;
  policyRoot: string;
  policyEntries: { symbol: string; token: Address; cap: string }[];
}

// ─────────────────────────── clients & keys ───────────────────────────

function transportFor(n: NetworkName, batch: boolean) {
  const opts = { timeout: n === "local" ? 10_000 : 60_000, retryCount: 2, ...(batch ? { batch: { wait: 4 } } : {}) };
  const urls = rpcsFor(n);
  return urls.length === 1 ? http(urls[0], opts) : fallback(urls.map((u) => http(u, opts)), { rank: false, retryCount: 2 });
}

export function publicClient(n: NetworkName = CFG.network): PublicClient {
  return createPublicClient({
    chain: chainFor(n),
    transport: transportFor(n, true), // JSON-RPC batching + automatic RPC failover
    pollingInterval: n === "local" ? 250 : 1000,
  }) as PublicClient;
}

const wallets = new Map<string, Wallet>();
export function walletFor(pk: Hex, n: NetworkName = CFG.network): Wallet {
  const key = `${n}:${pk}`;
  if (wallets.has(key)) return wallets.get(key)!;
  const account = privateKeyToAccount(pk, { nonceManager }); // concurrent-safe nonces per agent
  const chain = chainFor(n);
  const w = createWalletClient({ account, chain, transport: transportFor(n, false) });
  // A send that fails AFTER the nonce was reserved (e.g. gas estimation hits a revert) would leave a
  // nonce gap and every later tx from this agent would hang. Reset the manager on any failure.
  const guard = <F extends (...a: never[]) => Promise<unknown>>(f: F): F =>
    (async (...a: Parameters<F>) => {
      try {
        return await f(...a);
      } catch (e) {
        nonceManager.reset({ address: account.address, chainId: chain.id });
        throw e;
      }
    }) as F;
  w.writeContract = guard(w.writeContract.bind(w)) as typeof w.writeContract;
  w.sendTransaction = guard(w.sendTransaction.bind(w)) as typeof w.sendTransaction;
  w.deployContract = guard(w.deployContract.bind(w)) as typeof w.deployContract;
  wallets.set(key, w);
  return w;
}

const HARDHAT_MNEMONIC = "test test test test test test test test test test test junk";

/** Deterministic agent identities. Local: hardhat accounts. Remote: keccak(seed ‖ role). */
export function agentKey(role: string, n: NetworkName = CFG.network): Hex {
  if (n === "local") {
    const idx: Record<string, number> = { deployer: 0, signal: 1, risk: 2, execution: 3, settlement: 4, auditor: 5, guardian: 6, gateway: 7, noise: 8, treasury: 9 };
    const acct = mnemonicToAccount(HARDHAT_MNEMONIC, { addressIndex: idx[role] ?? 10 });
    const pk = acct.getHdKey().privateKey!;
    return `0x${Buffer.from(pk).toString("hex")}` as Hex;
  }
  if (role === "deployer") {
    if (!CFG.deployerKey) throw new Error("DEPLOYER_PRIVATE_KEY is required for remote networks");
    return CFG.deployerKey;
  }
  return keccak256(toBytes(`${CFG.agentSeed}|hspnet-agent|${role}`));
}

/**
 * Keys of the agents that work for ONE user's vault: keccak(seed ‖ owner ‖ vault index ‖ role).
 * Every (owner, vault) pair gets a distinct agent set — no key is ever shared between two users,
 * and nobody can create a vault that the server would run with someone else's agents.
 */
export function userAgentKey(owner: Address, index: number, role: string): Hex {
  return keccak256(toBytes(`${CFG.agentSeed}|hspnet-user-agent|${owner.toLowerCase()}|${index}|${role}`));
}

/** Registry roles (must match HspTypes.Role). */
export const ROLE_ID: Record<string, number> = { signal: 1, risk: 2, execution: 3, settlement: 4, auditor: 5 };

// ─────────────────────────── deployment ───────────────────────────

export async function deployContract(w: Wallet, pc: PublicClient, name: string, args: unknown[] = []): Promise<Address> {
  const a = artifact(name);
  const hash = await w.deployContract({ abi: a.abi, bytecode: a.bytecode, args, account: w.account, chain: w.chain });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (!r.contractAddress) throw new Error(`deploy ${name} failed`);
  return r.contractAddress;
}

/**
 * Contract write + receipt. `tight` (remote networks) prices the tx at the live gas price with a measured
 * gas limit, instead of the library's worst-case 2× fee reservation — big deploys fit a small balance.
 */
export async function send(w: Wallet, pc: PublicClient, address: Address, name: string, fn: string, args: unknown[] = [], value?: bigint, tight = false) {
  let fees = {};
  if (tight) {
    const [gp, est] = await Promise.all([
      pc.getGasPrice(),
      pc.estimateContractGas({ address, abi: abi(name), functionName: fn, args, account: w.account, value } as never),
    ]);
    fees = { gas: (est * 115n) / 100n, maxFeePerGas: (gp * 12n) / 10n, maxPriorityFeePerGas: gp };
  }
  const hash = await w.writeContract({ address, abi: abi(name), functionName: fn, args, account: w.account, chain: w.chain, value, ...fees } as never);
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${name}.${fn} reverted (${hash})`);
  return r;
}

/**
 * eth_getLogs in bounded windows — public RPCs cap the block range per query.
 * Works for any viem getContractEvents parameter set.
 */
export async function eventsChunked<T = unknown>(
  pc: PublicClient,
  params: { address: Address; abi: Abi; eventName: string },
  fromBlock: bigint,
  toBlock?: bigint,
  step = 4_000n,
): Promise<T[]> {
  const head = toBlock ?? (await pc.getBlockNumber());
  const out: T[] = [];
  for (let a = fromBlock; a <= head; a += step) {
    const b = a + step - 1n > head ? head : a + step - 1n;
    const logs = await pc.getContractEvents({ ...params, fromBlock: a, toBlock: b } as never);
    out.push(...(logs as T[]));
  }
  return out;
}

export function deploymentPath(n: NetworkName) {
  return resolve(PATHS.deployments, `${n}.json`);
}

export function loadDeployment(n: NetworkName): Deployment | null {
  const p = deploymentPath(n);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Deployment) : null;
}

export interface AgentIdentity {
  role: string;
  address: Address;
  encPub: Hex; // bytes32 X25519
  stealthMeta: Hex;
}

/**
 * Deploys the full HSP-Net stack: shared stateless pieces, the owner-less VaultFactory, and one
 * public demo vault created through that same factory.
 *
 *   local / hskTestnet -> a sandbox market is deployed (MockSwapRouter + test tokens + EIP-3009 USDC)
 *   hskMainnet         -> real tokens and router from env (BASE_TOKEN, HSKSWAP_ROUTER, MAINNET_ASSETS); no mocks
 *
 * Every step is checkpointed to deployments/<network>.partial.json, so an RPC failure mid-way resumes
 * where it stopped instead of re-deploying (and re-paying for) finished contracts.
 */
export async function deployAll(
  n: NetworkName,
  identities: AgentIdentity[],
  buildTree: (tokens: Record<string, Address>) => PolicyTree & { entries: { token: Address; cap: bigint }[] },
  log: (s: string) => void = console.log,
): Promise<Deployment> {
  const pc = publicClient(n);
  const deployer = walletFor(agentKey("deployer", n), n);
  const me = deployer.account.address;
  const mainnet = n === "hskMainnet";

  mkdirSync(PATHS.deployments, { recursive: true });
  const ckFile = resolve(PATHS.deployments, `${n}.partial.json`);
  const ck: Record<string, string> = existsSync(ckFile) ? JSON.parse(readFileSync(ckFile, "utf8")) : {};
  const save = () => writeFileSync(ckFile, JSON.stringify(ck, null, 2));
  if (Object.keys(ck).length) log(`  ↻ resuming from checkpoint (${Object.keys(ck).length} steps done)`);
  if (!ck.block) {
    ck.block = (await pc.getBlockNumber()).toString();
    save();
  }
  const D = async (key: string, name: string, args: unknown[] = []) => {
    if (ck[key]) return ck[key] as Address;
    const a = await deployContract(deployer, pc, name, args);
    ck[key] = a;
    save();
    log(`  ✓ ${key.padEnd(16)} ${a}`);
    return a;
  };
  const step = async (key: string, fn: () => Promise<unknown>) => {
    if (ck[key]) return;
    await fn();
    ck[key] = "done";
    save();
  };

  log(`▶ deploying HSP-Net to ${n} (chain ${pc.chain!.id}) from ${me}`);
  if (n !== "local") {
    const bal = await pc.getBalance({ address: me });
    const gp = await pc.getGasPrice();
    log(`  deployer balance ${Number(bal) / 1e18} HSK · gas price ${(Number(gp) / 1e9).toFixed(3)} gwei`);
  }

  // ── market ──
  let usdc: Address, whsk: Address, weth: Address, wbtc: Address, router: Address;
  const tokens: Deployment["tokens"] = {};
  if (mainnet) {
    // MAINNET_ASSETS="WHSK:0x…:18,WETH:0x…:18,WBTC:0x…:8"; BASE_TOKEN="0x…:6" (USDC/USDT); HSKSWAP_ROUTER (UniswapV2-compatible)
    const [baseAddr, baseDec = "6"] = (CFG.baseToken || "").split(":");
    if (!baseAddr || !CFG.hskswapRouter || !process.env.MAINNET_ASSETS) throw new Error("mainnet needs BASE_TOKEN, HSKSWAP_ROUTER and MAINNET_ASSETS in .env (see docs/guides/deploy.md)");
    usdc = getAddress(baseAddr);
    router = getAddress(CFG.hskswapRouter);
    tokens.USDC = { address: usdc, decimals: Number(baseDec), symbol: process.env.BASE_SYMBOL || "USDC" };
    for (const item of process.env.MAINNET_ASSETS.split(",")) {
      const [sym, addr, dec] = item.trim().split(":");
      tokens[sym] = { address: getAddress(addr), decimals: Number(dec), symbol: sym };
    }
    if (!tokens.WHSK || !tokens.WETH || !tokens.WBTC) throw new Error("MAINNET_ASSETS must define WHSK, WETH and WBTC");
    whsk = tokens.WHSK.address;
    weth = tokens.WETH.address;
    wbtc = tokens.WBTC.address;
  } else {
    usdc = await D("MockUSDC3009", "MockUSDC3009");
    whsk = await D("WHSK", "MockERC20", ["Wrapped HSK (sandbox)", "WHSK", 18]);
    weth = await D("WETH", "MockERC20", ["Wrapped Ether (sandbox)", "WETH", 18]);
    wbtc = await D("WBTC", "MockERC20", ["Wrapped BTC (sandbox)", "WBTC", 8]);
    router = (CFG.hskswapRouter as Address) || (await D("MockSwapRouter", "MockSwapRouter"));
    await step("pools", async () => {
      const big = parseUnits("1000000000", 18);
      for (const t of [usdc, whsk, weth, wbtc]) await send(deployer, pc, t, "MockERC20", "mint", [me, big]);
      for (const t of [usdc, whsk, weth, wbtc]) await send(deployer, pc, t, "MockERC20", "approve", [router, 2n ** 256n - 1n]);
      // pools priced to realistic levels: HSK≈$0.52, ETH≈$3,350, BTC≈$97,000
      await send(deployer, pc, router, "MockSwapRouter", "addLiquidity", [usdc, whsk, parseUnits("2000000", 6), parseUnits("3846153", 18)]);
      await send(deployer, pc, router, "MockSwapRouter", "addLiquidity", [usdc, weth, parseUnits("3000000", 6), parseUnits("895.5", 18)]);
      await send(deployer, pc, router, "MockSwapRouter", "addLiquidity", [usdc, wbtc, parseUnits("3000000", 6), parseUnits("30.93", 8)]);
      log("  ✓ sandbox pools seeded (USDC/WHSK, USDC/WETH, USDC/WBTC)");
    });
    tokens.USDC = { address: usdc, decimals: 6, symbol: "USDC" };
    tokens.WHSK = { address: whsk, decimals: 18, symbol: "WHSK" };
    tokens.WETH = { address: weth, decimals: 18, symbol: "WETH" };
    tokens.WBTC = { address: wbtc, decimals: 8, symbol: "WBTC" };
  }

  // ── core: stateless shared pieces + the owner-less factory ──
  const tree = buildTree({ USDC: usdc, WHSK: whsk, WETH: weth, WBTC: wbtc });
  const p3 = await D("PoseidonT3", "PoseidonT3");
  const p6 = await D("PoseidonT6", "PoseidonT6");
  const verifier = await D("PolicyVerifier", "PolicyVerifier");
  const announcer = await D("StealthAnnouncer", "StealthAnnouncer");
  const govDeployer = await D("GovernorDeployer", "GovernorDeployer");
  const vaultDeployer = await D("VaultDeployer", "VaultDeployer");
  const timelock = n === "local" ? 300 : 86_400;
  const factory = await D("VaultFactory", "VaultFactory", [govDeployer, vaultDeployer, verifier, p3, p6, usdc, router, [whsk, weth, wbtc], tree.root, timelock]);

  // ── the public demo vault: created through the same factory as every user vault ──
  if (!ck.demoVault) {
    const agentInits = identities.filter((i) => ROLE_ID[i.role]).map((i) => ({
      agent: i.address, role: ROLE_ID[i.role], encPubKey: i.encPub, stealthMetaAddress: i.stealthMeta, metadataURI: `hspnet://agent/${i.role}`,
    }));
    const guardianAddr = identities.find((i) => i.role === "guardian")?.address ?? me;
    const rc = await send(deployer, pc, factory, "VaultFactory", "createVault", [DEFAULT_POLICY, agentInits, guardianAddr], undefined, n !== "local");
    const ev = parseEventLogs({ abi: abi("VaultFactory"), logs: rc.logs, eventName: "VaultCreated" })[0] as unknown as { args: { vault: Address; governor: Address; registry: Address } };
    Object.assign(ck, { demoVault: ev.args.vault, demoGovernor: ev.args.governor, demoRegistry: ev.args.registry });
    save();
    log(`  ✓ demo vault        ${ev.args.vault} (createVault gas ${rc.gasUsed})`);
  }
  const vault = ck.demoVault as Address, governor = ck.demoGovernor as Address, registry = ck.demoRegistry as Address;
  const agents: Record<string, Address> = {};
  for (const id of identities) agents[id.role] = id.address;

  // ── capital & agent working funds ──
  if (!mainnet) {
    await step("demoDeposit", async () => {
      await send(deployer, pc, usdc, "MockERC20", "approve", [vault, 2n ** 256n - 1n]);
      await send(deployer, pc, vault, "AgentVault", "deposit", [usdc, parseUnits("250000", 6)]);
    });
    await step("agentUsdc", async () => {
      for (const id of identities) if (["signal", "execution", "treasury"].includes(id.role)) await send(deployer, pc, usdc, "MockERC20", "mint", [id.address, parseUnits("500", 6)]);
      const noise = identities.find((i) => i.role === "noise")?.address;
      if (noise) for (const t of [usdc, whsk, weth, wbtc]) await send(deployer, pc, t, "MockERC20", "mint", [noise, parseUnits("50000000", 18)]);
    });
  }
  if (n !== "local") {
    await step("agentGas", async () => {
      // only roles that SEND transactions need gas. Treasury/auditor never do: HSP payments are
      // EIP-3009 signatures broadcast by the gateway, so payers (incl. stealth addresses) stay gasless.
      for (const id of identities) {
        if (!["signal", "risk", "execution", "settlement", "guardian", "noise"].includes(id.role)) continue;
        const amt = parseEther(process.env.AGENT_GAS_FUND || (id.role === "guardian" ? "0.002" : "0.008"));
        if ((await pc.getBalance({ address: id.address })) >= amt / 2n) continue;
        await pc.waitForTransactionReceipt({ hash: await deployer.sendTransaction({ to: id.address, value: amt, account: deployer.account, chain: deployer.chain }) });
      }
    });
  }
  log(mainnet ? "  ✓ demo agents funded with gas (mainnet: no test capital)" : "  ✓ demo vault funded with 250,000 USDC; agent fee wallets funded");

  const dep: Deployment = {
    network: n,
    chainId: pc.chain!.id,
    deployedAt: new Date().toISOString(),
    block: ck.block,
    contracts: { factory, governorDeployer: govDeployer, vaultDeployer, registry, governor, vault, announcer, verifier, router, poseidonT3: p3, poseidonT6: p6 },
    tokens,
    agents,
    policyRoot: tree.root.toString(),
    policyEntries: tree.entries.map((e) => ({
      symbol: Object.entries(tokens).find(([, t]) => getAddress(t.address) === getAddress(e.token))?.[0] ?? "?",
      token: e.token,
      cap: e.cap.toString(),
    })),
  };
  writeFileSync(deploymentPath(n), JSON.stringify(dep, null, 2));
  rmSync(ckFile, { force: true });
  log(`✔ deployment written to deployments/${n}.json`);
  return dep;
}
