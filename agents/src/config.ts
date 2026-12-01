import { config as loadEnv } from "dotenv";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineChain, type Chain } from "viem";
import { hardhat } from "viem/chains";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "../..");
// the project .env wins over machine-wide variables (a stale global OPENROUTER_API_KEY once shadowed it);
// hosts like Railway have no .env file, so their dashboard variables still apply
loadEnv({ path: resolve(ROOT, ".env"), override: true });

export const hskTestnet = defineChain({
  id: 133,
  name: "HashKey Chain Testnet",
  nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
  rpcUrls: { default: { http: [process.env.HSK_TESTNET_RPC || "https://testnet.hsk.xyz"] } },
  blockExplorers: { default: { name: "HSK Explorer", url: "https://testnet-explorer.hskchain.net" } },
  testnet: true,
});

export const hskMainnet = defineChain({
  id: 177,
  name: "HashKey Chain",
  nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 },
  rpcUrls: { default: { http: [process.env.HSK_MAINNET_RPC || "https://mainnet.hsk.xyz"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://hsk.blockscout.com" } },
});

export type NetworkName = "local" | "hskTestnet" | "hskMainnet";

const env = (k: string, d = "") => process.env[k] ?? d;
const num = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);

const argNet = process.argv.includes("--network") ? process.argv[process.argv.indexOf("--network") + 1] : undefined;

export const CFG = {
  network: (argNet ?? env("NETWORK", "local")) as NetworkName,
  rpcUrl: env("RPC_URL"),
  deployerKey: env("DEPLOYER_PRIVATE_KEY") as `0x${string}` | "",
  agentSeed: env("AGENT_SEED", "hspnet-local-dev-seed"),
  port: num("PORT", 8787),

  // LLM — OpenRouter (OpenAI-compatible). Any model id from openrouter.ai/models.
  openrouterKey: env("OPENROUTER_API_KEY"),
  signalModel: env("OPENROUTER_SIGNAL_MODEL", env("OPENROUTER_MODEL")),
  riskModel: env("OPENROUTER_RISK_MODEL", env("OPENROUTER_MODEL")),

  // HSP
  hspMode: env("HSP_MODE", "sim") as "sim" | "mcp",
  hspUrl: env("HSP_MCP_URL", "https://mcp-qa.hashkeymerchant.com/"),
  hspMerchant: env("HSP_MERCHANT_NAME", "HSP-Net"),
  hspApproval: env("HSP_APPROVAL", "") as "" | "auto" | "human",
  hspPaymentRpc: env("HSP_PAYMENT_RPC"), // RPC of the network HSP settles on (balance checks)

  // economics (USD)
  feeRiskEval: env("FEE_RISK_EVAL", "0.50"),
  feeSettlement: env("FEE_SETTLEMENT", "0.25"),
  bountySignal: env("BOUNTY_SIGNAL", "1.00"),
  agentDailyBudgetUsd: num("AGENT_DAILY_BUDGET_USD", 25),

  // loop
  tickMs: num("TICK_MS", 4000),
  autoTrade: env("AUTO_TRADE", "1") === "1",
  noiseTrader: env("NOISE_TRADER", "1") === "1",

  // optional real market wiring (mainnet). If unset, a sandbox market is deployed.
  hskswapRouter: env("HSKSWAP_ROUTER"),
  baseToken: env("BASE_TOKEN"),
};

export function chainFor(n: NetworkName): Chain {
  if (n === "hskTestnet") return hskTestnet;
  if (n === "hskMainnet") return hskMainnet;
  return hardhat;
}

/** Primary + fallback RPCs (both official HashKey endpoints) — public RPC DNS blips are common. */
export function rpcsFor(n: NetworkName): string[] {
  if (CFG.rpcUrl) return [CFG.rpcUrl];
  if (n === "hskTestnet") return [process.env.HSK_TESTNET_RPC || "https://testnet.hsk.xyz", "https://testnet.hskchain.net"];
  if (n === "hskMainnet") return [process.env.HSK_MAINNET_RPC || "https://mainnet.hsk.xyz", "https://mainnet.hskchain.net"];
  return ["http://127.0.0.1:8545"];
}

export function rpcFor(n: NetworkName): string {
  if (CFG.rpcUrl) return CFG.rpcUrl;
  if (n === "local") return "http://127.0.0.1:8545";
  return chainFor(n).rpcUrls.default.http[0];
}

export const PATHS = {
  circuits: resolve(ROOT, "circuits/build"),
  artifacts: resolve(ROOT, "contracts/artifacts"),
  deployments: resolve(ROOT, "deployments"),
  data: resolve(ROOT, "agents/.data"),
  dashboard: resolve(ROOT, "dashboard/dist"),
};

/** Default policy — mirrors the on-chain RiskPolicy struct. */
export const DEFAULT_POLICY = {
  maxPositionBps: 1500, // 15% of NAV per trade
  maxDailyDrawdownBps: 800, // 8% daily drawdown breaker
  maxSlippageBps: 100, // 1%
  minRiskScore: 6000,
  maxTradesPerDay: 200,
  cooldownSeconds: num("COOLDOWN_SECONDS", 5),
  maxMandateTTL: 1800,
};
