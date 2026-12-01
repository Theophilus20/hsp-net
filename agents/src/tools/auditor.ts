/**
 * Auditor / regulator tool — independent verification with ONLY: an RPC endpoint, the deployment
 * addresses, the ciphertext store, and the auditor's view key.
 *
 *   1. Rebuilds the Decision Journal from on-chain JournalEntry events and recomputes every head.
 *   2. For every settled mandate: fetches the sealed decision log by its on-chain hash, checks the
 *      ciphertext hash matches the chain (storage is untrusted), decrypts with the view key, and
 *      cross-checks the plaintext intent against the on-chain Poseidon commitment.
 *
 *   npm run auditor                  # local
 *   NETWORK=hskTestnet npm run auditor
 */
import { encodeAbiParameters, keccak256, type Hex } from "viem";
import { CFG } from "../config.js";
import { abi, agentKey, eventsChunked, loadDeployment, publicClient } from "../chain.js";
import { deriveAgentKeys, EncryptedStore } from "../agents/context.js";
import { envelopeHash, openJson } from "../crypto/envelope.js";
import { initPoseidon, intentCommitment } from "../crypto/poseidon.js";

const KINDS = ["Proposed", "Approved", "Rejected", "Executed", "Settled", "Expired", "Cancelled", "PolicyChanged", "Paused", "Unpaused"];

async function main() {
  await initPoseidon();
  const dep = loadDeployment(CFG.network);
  if (!dep) throw new Error(`no deployment for ${CFG.network}`);
  const pc = publicClient(CFG.network);
  const auditor = deriveAgentKeys(agentKey("auditor", CFG.network)).enc;
  const store = new EncryptedStore();

  console.log(`HSP-Net audit · ${CFG.network} (chain ${dep.chainId}) · governor ${dep.contracts.governor}\n`);

  // ── 1. journal integrity ──
  const logs = (await eventsChunked(pc, { address: dep.contracts.governor, abi: abi("RiskGovernor"), eventName: "JournalEntry" }, BigInt(dep.block))) as unknown as Array<{ args: Record<string, unknown> }>;
  let prev = `0x${"0".repeat(64)}` as Hex;
  let ok = true;
  const counts: Record<string, number> = {};
  for (const l of logs) {
    const a = l.args;
    const head = keccak256(encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint8" }, { type: "bytes32" }, { type: "uint256" }],
      [prev, a.index as bigint, a.mandateId as Hex, Number(a.kind), a.payloadHash as Hex, BigInt(a.timestamp as bigint)],
    ));
    if (head !== a.head || a.prevHead !== prev) {
      ok = false;
      console.log(`  ✕ journal broken at #${a.index}`);
    }
    counts[KINDS[Number(a.kind)]] = (counts[KINDS[Number(a.kind)]] ?? 0) + 1;
    prev = a.head as Hex;
  }
  const onchainHead = (await pc.readContract({ address: dep.contracts.governor, abi: abi("RiskGovernor"), functionName: "journalHead" })) as Hex;
  ok = ok && prev === onchainHead;
  console.log(`Journal: ${logs.length} entries · recomputed head ${prev.slice(0, 18)}… ${ok ? "== on-chain head ✓" : "MISMATCH ✕"}`);
  console.log(`         ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join("  ")}\n`);

  // ── 2. settled mandates: decrypt + cross-check ──
  const settled = (await eventsChunked(pc, { address: dep.contracts.governor, abi: abi("RiskGovernor"), eventName: "MandateSettled" }, BigInt(dep.block))) as unknown as Array<{ args: { mandateId: Hex; settlementHash: Hex; encryptedLogHash: Hex } }>;
  let verified = 0;
  for (const s of settled) {
    const rec = store.get(s.args.encryptedLogHash);
    if (!rec) {
      console.log(`  ? ${s.args.mandateId.slice(0, 12)}… ciphertext not available in this store`);
      continue;
    }
    const hashOk = envelopeHash(rec.envelope) === s.args.encryptedLogHash;
    const log = openJson<{ intent: Record<string, string>; risk: { score: number; llmModel?: string }; hsp: Array<{ usd: string; payTo: string; status: string }>; execution: { txHash: Hex }; thesis: string }>(rec.envelope, auditor);
    const m = (await pc.readContract({ address: dep.contracts.governor, abi: abi("RiskGovernor"), functionName: "getMandate", args: [s.args.mandateId] })) as { commitment: bigint };
    const c = intentCommitment({ tokenIn: log.intent.tokenIn as Hex, tokenOut: log.intent.tokenOut as Hex, amountIn: BigInt(log.intent.amountIn), minAmountOut: BigInt(log.intent.minAmountOut), salt: BigInt(log.intent.salt) });
    const commitOk = c === m.commitment;
    if (hashOk && commitOk) verified++;
    const sym = (a: string) => Object.entries(dep.tokens).find(([, t]) => t.address.toLowerCase() === a.toLowerCase())?.[0] ?? a.slice(0, 8);
    console.log(`  ${hashOk && commitOk ? "✓" : "✕"} ${s.args.mandateId.slice(0, 12)}…  ${sym(log.intent.tokenIn)}→${sym(log.intent.tokenOut)}  risk=${log.risk.score}  hsp=${log.hsp.map((p) => `$${p.usd}`).join("+")}  ` +
      `ciphertext ${hashOk ? "matches chain" : "TAMPERED"} · plaintext ${commitOk ? "opens commitment" : "DOES NOT open commitment"}`);
  }
  console.log(`\nSettled mandates verified: ${verified}/${settled.length}`);
  process.exit(ok && verified === settled.length ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
