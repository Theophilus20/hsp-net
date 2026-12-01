import { test } from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount } from "viem/accounts";
import { generateX25519, seal, open, envelopeHash } from "./envelope.js";
import { stealthKeysFromSeed, generateStealthAddress, checkStealthAddress, computeStealthKey, parseMetaAddress, encodeMetadata, decodeMetadata } from "./stealth.js";
import { initPoseidon, PolicyTree, intentCommitment, randomSalt, SNARK_FIELD } from "./poseidon.js";
import { extractJson } from "../llm/openrouter.js";

test("sealed envelope: every recipient opens, outsiders cannot", () => {
  const [a, b, c, eve] = [generateX25519(), generateX25519(), generateX25519(), generateX25519()];
  const env = seal("intent", "secret trade", [a, b, c].map((k, i) => ({ id: `r${i}`, publicKey: k.publicKey })), "aad");
  for (const k of [a, b, c]) assert.equal(new TextDecoder().decode(open(env, k)), "secret trade");
  assert.throws(() => open(env, eve), /not a recipient/);
});

test("sealed envelope: tampering is detected (AES-GCM) and changes the on-chain hash", () => {
  const k = generateX25519();
  const env = seal("intent", "x".repeat(64), [{ id: "r", publicKey: k.publicKey }]);
  const h = envelopeHash(env);
  const bad = { ...env, ct: (env.ct.slice(0, -2) + (env.ct.endsWith("00") ? "01" : "00")) as `0x${string}` };
  assert.notEqual(envelopeHash(bad), h);
  assert.throws(() => open(bad, k));
});

test("ERC-5564: recipient finds and controls the stealth address; others do not", () => {
  const bob = stealthKeysFromSeed(new Uint8Array(32).fill(1));
  const eve = stealthKeysFromSeed(new Uint8Array(32).fill(2));
  const pay = generateStealthAddress(bob.metaAddress);
  const found = checkStealthAddress(pay.ephemeralPubKey, bob.viewingKey, parseMetaAddress(bob.metaAddress).spendPub, pay.viewTag);
  assert.equal(found, pay.stealthAddress);
  const pk = computeStealthKey(pay.ephemeralPubKey, bob.viewingKey, bob.spendingKey);
  assert.equal(privateKeyToAccount(pk).address, pay.stealthAddress);
  const eveSees = checkStealthAddress(pay.ephemeralPubKey, eve.viewingKey, parseMetaAddress(eve.metaAddress).spendPub);
  assert.notEqual(eveSees, pay.stealthAddress);
  const meta = decodeMetadata(encodeMetadata(pay.viewTag, `0x${"ab".repeat(32)}`));
  assert.equal(meta.viewTag, pay.viewTag);
});

test("Poseidon commitment + policy tree are well-formed field elements", async () => {
  await initPoseidon();
  const t = new PolicyTree([
    { token: "0x5FbDB2315678afecb367f032d93F642f64180aa3", cap: 10n },
    { token: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512", cap: 20n },
  ]);
  assert.ok(t.root > 0n && t.root < SNARK_FIELD);
  const p = t.proof("0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512");
  assert.equal(p.pathElements.length, 4);
  assert.deepEqual(p.pathIndices, [1, 0, 0, 0]);
  const c1 = intentCommitment({ tokenIn: "0x5FbDB2315678afecb367f032d93F642f64180aa3", tokenOut: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512", amountIn: 5n, minAmountOut: 1n, salt: randomSalt() });
  const c2 = intentCommitment({ tokenIn: "0x5FbDB2315678afecb367f032d93F642f64180aa3", tokenOut: "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512", amountIn: 5n, minAmountOut: 1n, salt: randomSalt() });
  assert.notEqual(c1, c2, "salt hides identical intents");
});

test("LLM JSON extraction tolerates fences and prose", () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"a":1,"b":"}"}\n```'), { a: 1, b: "}" });
  assert.deepEqual(extractJson('thinking... {"approve":false,"score":10} done'), { approve: false, score: 10 });
  assert.equal(extractJson("no json here"), null);
});
