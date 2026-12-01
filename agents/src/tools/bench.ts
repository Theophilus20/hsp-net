/**
 * Micro-benchmarks for the privacy stack (no chain required).
 *   npm run bench
 */
import { initPoseidon, PolicyTree, intentCommitment, randomSalt, type Intent } from "../crypto/poseidon.js";
import { generateX25519, seal, open } from "../crypto/envelope.js";
import { stealthKeysFromSeed, generateStealthAddress, checkStealthAddress, parseMetaAddress } from "../crypto/stealth.js";
import { PolicyProver } from "../zk/prover.js";
import { PATHS } from "../config.js";
import type { Address } from "viem";

const T = (a: Address) => a;
const tokens = { USDC: T("0x5FbDB2315678afecb367f032d93F642f64180aa3"), WHSK: T("0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512"), WETH: T("0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0") };

async function time<T>(label: string, n: number, fn: (i: number) => Promise<T> | T) {
  const t0 = performance.now();
  for (let i = 0; i < n; i++) await fn(i);
  const ms = performance.now() - t0;
  console.log(`${label.padEnd(44)} ${(ms / n).toFixed(n > 50 ? 3 : 1).padStart(9)} ms/op   ${(1000 / (ms / n)).toFixed(0).padStart(7)} op/s   (n=${n})`);
}

async function main() {
  await initPoseidon();
  const tree = new PolicyTree([{ token: tokens.USDC, cap: 40_000_000_000n }, { token: tokens.WHSK, cap: 10n ** 23n }, { token: tokens.WETH, cap: 12n * 10n ** 18n }]);
  const intent = (): Intent => ({ tokenIn: tokens.USDC, tokenOut: tokens.WHSK, amountIn: 5_000_000_000n, minAmountOut: 1n, salt: randomSalt() });
  console.log("HSP-Net privacy stack benchmarks\n");

  await time("Poseidon(5) intent commitment", 2000, () => intentCommitment(intent()));
  await time("Policy Merkle proof (depth 4)", 2000, () => tree.proof(tokens.WHSK));

  const r = [generateX25519(), generateX25519(), generateX25519()];
  const body = JSON.stringify({ ...intent(), amountIn: "5000000000", minAmountOut: "1", salt: "1" });
  const env = seal("intent", body, r.map((k, i) => ({ id: String(i), publicKey: k.publicKey })));
  await time("Seal envelope → 3 recipients (X25519+AES-GCM)", 500, () => seal("intent", body, r.map((k, i) => ({ id: String(i), publicKey: k.publicKey }))));
  await time("Open envelope", 500, () => open(env, r[1]));

  const keys = stealthKeysFromSeed(new Uint8Array(32).fill(7));
  const spendPub = parseMetaAddress(keys.metaAddress).spendPub;
  const pays = Array.from({ length: 300 }, () => generateStealthAddress(keys.metaAddress));
  await time("Derive stealth address (ERC-5564)", 300, () => generateStealthAddress(keys.metaAddress));
  await time("Scan announcement (view tag hit)", 300, (i) => checkStealthAddress(pays[i].ephemeralPubKey, keys.viewingKey, spendPub, pays[i].viewTag));
  const other = stealthKeysFromSeed(new Uint8Array(32).fill(9));
  await time("Scan announcement (not mine, view-tag reject)", 300, (i) => checkStealthAddress(pays[i].ephemeralPubKey, other.viewingKey, parseMetaAddress(other.metaAddress).spendPub, pays[i].viewTag));

  const prover = new PolicyProver(PATHS.circuits);
  const cold = await prover.warmup(tree, intent(), tokens.USDC);
  console.log(`${"Groth16 prover cold start".padEnd(44)} ${cold.toFixed(0).padStart(9)} ms`);
  await time("Groth16 PolicyCompliance proof (warm)", 10, (i) => prover.prove(intent(), tree, BigInt(i), tokens.USDC));
  const p = await prover.prove(intent(), tree, 0n, tokens.USDC);
  await time("Groth16 verify (off-chain)", 20, () => prover.verifyLocal(p));

  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
