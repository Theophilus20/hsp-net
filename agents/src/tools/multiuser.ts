/**
 * End-to-end isolation check against a RUNNING server (local devnet by default):
 *
 *   two users → each creates a vault through the VaultFactory with the agent set the server
 *   provisions for them → deposits → runs a trade on THEIR OWN vault → we assert that
 *   ownership, agents, mandates, journals and auditor keys never cross between users.
 *
 *   npm run e2e:users            (server must be running: npm start -- --network local)
 */
import { createPublicClient, createWalletClient, http, parseUnits, getAddress, parseEventLogs, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import { abi, loadDeployment } from "../chain.js";
import { POLICY_PROFILES } from "../orchestrator.js";

const API = process.env.API ?? "http://localhost:8787";
const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const MNEMONIC = "test test test test test test test test test test test junk";

const j = async (path: string, init?: RequestInit & { token?: string }) => {
  const r = await fetch(API + path, { ...init, headers: { "content-type": "application/json", ...(init?.token ? { authorization: `Bearer ${init.token}` } : {}) } });
  const body = await r.json();
  if (!r.ok) throw new Error(`${path} → ${r.status} ${JSON.stringify(body)}`);
  return body;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const check = (ok: boolean, what: string) => {
  console.log(`  ${ok ? "✓" : "✗"} ${what}`);
  if (!ok) process.exitCode = 1;
};

async function main() {
  const dep = loadDeployment("local");
  if (!dep?.contracts.factory) throw new Error("no local factory deployment — start the server first");
  const pc = createPublicClient({ chain: hardhat, transport: http(RPC) });
  const users = [12, 13].map((i) => mnemonicToAccount(MNEMONIC, { addressIndex: i }));
  const made: Array<{ owner: Address; vault: Address; governor: Address; registry: Address; token: string; agents: Record<string, Address> }> = [];

  for (const [n, acct] of users.entries()) {
    console.log(`\n▶ user ${n + 1} ${acct.address}`);
    const w = createWalletClient({ account: acct, chain: hardhat, transport: http(RPC) });
    // sign in (EIP-191)
    const { message } = await j("/api/auth/challenge", { method: "POST", body: JSON.stringify({ address: acct.address }) });
    const sess = await j("/api/auth/verify", { method: "POST", body: JSON.stringify({ address: acct.address, signature: await acct.signMessage({ message }) }) });
    console.log(`  · signed in as ${sess.role}`);

    // the server provisions a dedicated agent set for (this owner, vault #0)
    const prov = await j(`/api/provision?owner=${acct.address}`);
    const hash = await w.writeContract({ address: dep.contracts.factory, abi: abi("VaultFactory"), functionName: "createVault", args: [n === 0 ? POLICY_PROFILES.balanced : POLICY_PROFILES.aggressive, prov.agents, prov.guardian] });
    const rc = await pc.waitForTransactionReceipt({ hash });
    const ev = parseEventLogs({ abi: abi("VaultFactory"), logs: rc.logs, eventName: "VaultCreated" })[0] as unknown as { args: { vault: Address; governor: Address; registry: Address } };
    console.log(`  vault ${ev.args.vault} (createVault gas ${rc.gasUsed})`);

    // fund: test USDC is public-mint on the sandbox token, then deposit into MY vault
    const usdc = dep.tokens.USDC.address;
    await pc.waitForTransactionReceipt({ hash: await w.writeContract({ address: usdc, abi: abi("MockERC20"), functionName: "mint", args: [acct.address, parseUnits("20000", 6)] }) });
    await pc.waitForTransactionReceipt({ hash: await w.writeContract({ address: usdc, abi: abi("MockERC20"), functionName: "approve", args: [ev.args.vault, parseUnits("20000", 6)] }) });
    await pc.waitForTransactionReceipt({ hash: await w.writeContract({ address: ev.args.vault, abi: abi("AgentVault"), functionName: "deposit", args: [usdc, parseUnits("20000", 6)] }) });

    // wait for the server to discover the vault and fund its agents
    let detail: { hosted: boolean; owner: Address; agents: Record<string, { address: Address }>; funds: Record<string, { gas: string }> } | null = null;
    for (let i = 0; i < 40; i++) {
      detail = await j(`/api/vaults/${ev.args.vault}`).catch(() => null);
      if (detail?.hosted && Number(detail.funds?.signal?.gas ?? 0) > 0) break;
      await sleep(500);
    }
    check(!!detail?.hosted, "server discovered the vault and runs its dedicated agents");
    check(getAddress(detail!.owner) === acct.address, "vault owner = user (no handover step)");
    const me = await j("/api/auth/me", { token: sess.token });
    check(me.role === "operator" && me.vaults.includes(ev.args.vault), "session upgraded to operator of exactly this vault");
    made.push({ owner: acct.address, ...ev.args, token: sess.token, agents: Object.fromEntries(Object.entries(detail!.agents).map(([r, a]) => [r, a.address])) });
  }

  const [A, B] = made;
  console.log("\n▶ isolation");
  const shared = Object.values(A.agents).filter((a) => Object.values(B.agents).includes(a));
  check(shared.length === 0, "no agent address is shared between the two users");
  const demo = await j(`/api/vaults/${dep.contracts.vault}`);
  check(Object.values(A.agents).every((a) => !Object.values(demo.agents as Record<string, { address: Address }>).some((d) => d.address === a)), "user agents are distinct from the demo vault's agents");
  // ownership is enforced server-side too
  const denied = await j(`/api/vaults/${B.vault}/autopilot`, { method: "POST", token: A.token, body: JSON.stringify({ on: false }) }).then(() => false, (e) => /403/.test(String(e)));
  check(denied, "user A cannot switch user B's autopilot (403)");
  const keyDenied = await j(`/api/vaults/${B.vault}/auditor-key`, { token: A.token }).then(() => false, (e) => /403/.test(String(e)));
  check(keyDenied, "user A cannot read user B's auditor view key (403)");
  const kA = await j(`/api/vaults/${A.vault}/auditor-key`, { token: A.token });
  const kB = await j(`/api/vaults/${B.vault}/auditor-key`, { token: B.token });
  check(kA.key !== kB.key, "each vault has its own auditor view key");

  console.log("\n▶ trades on each user's own vault");
  for (const u of made) await j(`/api/vaults/${u.vault}/autopilot`, { method: "POST", token: u.token, body: JSON.stringify({ on: false }) });
  for (const u of made) await j("/api/scenario/trade", { method: "POST", token: u.token, body: JSON.stringify({ vault: u.vault }) });
  const mandatesOf = async (u: (typeof made)[number]) =>
    (await j(`/api/state?owner=${u.owner}&vault=${u.vault}`)).mandates as Array<{ vault: string; stage: string; mandateId: Hex }>;
  for (let i = 0; i < 120; i++) {
    let done = true;
    for (const u of made) if (!(await mandatesOf(u)).some((m) => ["settled", "failed", "rejected", "blocked"].includes(m.stage))) done = false;
    if (done) break;
    await sleep(1000);
  }
  // privacy: user A's dashboard state never contains user B's vault
  const stA = await j(`/api/state?owner=${made[0].owner}`);
  check(!(stA.vaults as Array<{ vault: string }>).some((v) => v.vault === made[1].vault), "user A's dashboard state does not include user B's vault");
  for (const u of made) {
    const mine = await mandatesOf(u);
    check(mine.every((m) => m.vault === u.vault) && mine.some((m) => m.stage === "settled"), `${u.owner.slice(0, 8)}…: trade settled on its own vault (${mine.map((m) => m.stage).join(", ")})`);
    // the settlement entry lands one journal poll (≈1 tick) after the mandate shows "settled"
    let jr = await j(`/api/journal?vault=${u.vault}`);
    for (let i = 0; i < 20 && jr.entries.length < 4; i++) {
      await sleep(1000);
      jr = await j(`/api/journal?vault=${u.vault}`);
    }
    check(jr.verification.valid && jr.entries.length >= 4, `${u.owner.slice(0, 8)}…: own hash-chained journal (${jr.entries.length} entries, valid)`);
    // every mandate this vault's governor journaled belongs to this vault in the tracker
    const ids = new Set(mine.map((m) => m.mandateId));
    const foreign = (jr.entries as Array<{ mandateId: Hex }>).filter((e) => e.mandateId !== "0x" + "0".repeat(64) && !ids.has(e.mandateId));
    check(foreign.length === 0, `${u.owner.slice(0, 8)}…: no foreign mandates in its journal`);
  }
  const reg = (r: Address, a: Address, role: number) => pc.readContract({ address: r, abi: abi("AgentRegistry"), functionName: "hasRole", args: [a, role] });
  check(!(await reg(B.registry, A.agents.signal, 1)) && !(await reg(A.registry, B.agents.signal, 1)), "on-chain: neither user's Signal agent is registered in the other's registry");

  console.log("\n▶ owner rules: stop-loss / take-profit");
  const A0 = made[0];
  const rules = { appetite: 3, stopLossPct: 1, takeProfitPct: 2, maxPositionPct: 10 };
  const bad = await j(`/api/vaults/${A0.vault}/strategy`, { method: "POST", token: made[1].token, body: JSON.stringify(rules) }).then(() => false, (e) => /403/.test(String(e)));
  check(bad, "user B cannot change user A's trading rules (403)");
  const saved = await j(`/api/vaults/${A0.vault}/strategy`, { method: "POST", token: A0.token, body: JSON.stringify(rules) });
  check(saved.strategy.stopLossPct === 1, "user A saved tight rules (stop 1%, target 2%)");
  const pos = (await j(`/api/vaults/${A0.vault}`)).positions as Array<{ symbol: string; entry: number | null }>;
  check(pos.length > 0 && pos.every((p) => p.entry !== null), `open position has an on-chain entry price (${pos.map((p) => `${p.symbol}@${p.entry?.toPrecision(5)}`).join(", ")})`);
  let exitStage = "";
  for (let i = 0; i < 180 && !exitStage; i++) {
    const m = (await mandatesOf(A0)).find((x) => /stop-loss|take-profit/.test((x as { note?: string }).note ?? "") && ["settled", "failed", "rejected"].includes(x.stage));
    if (m) exitStage = `${(m as { note?: string }).note} → ${m.stage}`;
    else await sleep(1000);
  }
  check(exitStage.endsWith("settled"), `agents exited by rule without being asked (${exitStage || "no trigger within 3 min"})`);
  console.log(process.exitCode ? "\n✗ isolation check FAILED" : "\n✔ two users, two fully separate agent economies");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
