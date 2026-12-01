/**
 * HSP-Net entry point.
 *
 *   npm start                       # local: spawns a Hardhat node, deploys, runs the society
 *   NETWORK=hskTestnet npm start    # HashKey Chain testnet (133)
 *   npm start -- --scenario all     # run every demo scenario once, print a report, exit
 */
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { CFG, ROOT } from "./config.js";
import { Society } from "./orchestrator.js";
import { startServer } from "./server.js";

async function rpcAlive(url: string) {
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) });
    return r.ok;
  } catch {
    return false;
  }
}

async function ensureLocalNode(): Promise<ChildProcess | null> {
  if (await rpcAlive("http://127.0.0.1:8545")) return null;
  console.log("▶ starting local Hardhat node on :8545");
  const child = spawn("npx", ["hardhat", "node"], { cwd: resolve(ROOT, "contracts"), shell: true, stdio: ["ignore", "ignore", "inherit"] });
  for (let i = 0; i < 120; i++) {
    if (await rpcAlive("http://127.0.0.1:8545")) return child;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("hardhat node did not start");
}

async function main() {
  const args = process.argv.slice(2);
  const scenarioArg = args.includes("--scenario") ? args[args.indexOf("--scenario") + 1] : undefined;
  const node = CFG.network === "local" ? await ensureLocalNode() : null;
  const cleanup = () => { node?.kill(); process.exit(0); };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);

  const society = new Society(CFG.network);
  await society.boot();

  if (scenarioArg) {
    // headless demo run → prints an end-to-end report (used for CI and the demo video)
    society.bus.on("agent.log", (l: { role: string; level: string; msg: string }) => console.log(`  [${l.role.padEnd(10)}] ${l.msg}`));
    for (let i = 0; i < 8; i++) {
      await society.ctx.market.tick();
    }
    const list = scenarioArg === "all" || scenarioArg === "full" ? ["trade", "oversize", "injection", "risky", "rogue-executor", "pause", "trade"] : scenarioArg.split(",");
    const results: Record<string, string> = {};
    for (const s of list) {
      console.log(`\n━━ scenario: ${s} ━━`);
      results[`${Object.keys(results).length + 1}. ${s}`] = await society.scenario(s);
    }
    await society.pollLogs();
    console.log("\n━━ report ━━");
    console.table(results);
    console.log("journal:", society.verifyJournal());
    console.log("stats:", JSON.stringify(society.stats(), null, 2));
    console.log("economy:", society.economy);
    node?.kill();
    process.exit(0);
  }

  startServer(society);
  society.start();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
