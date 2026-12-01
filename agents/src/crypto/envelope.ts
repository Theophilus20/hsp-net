/**
 * Sealed envelopes — multi-recipient hybrid encryption for agent-to-agent messages.
 *
 *   CEK  ← random 256-bit content key
 *   body ← AES-256-GCM(CEK, plaintext, aad)
 *   for each recipient R:
 *     shared ← X25519(ephemeral_sk, R.pub)
 *     KEK    ← HKDF-SHA256(shared, salt = epk ‖ R.pub, info = "hspnet/v1/kek")
 *     wrap   ← AES-256-GCM(KEK, CEK)
 *
 * One ephemeral key per envelope gives forward secrecy for the sender side; binding the
 * recipient public key into the HKDF salt prevents key-confusion between recipients.
 * Typical recipients of a sealed trade intent: Risk Agent, Execution Agent, Auditor
 * (view key → selective disclosure to a regulator, invisible to everyone else).
 */
import { x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha256";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { keccak256, toBytes, bytesToHex, hexToBytes, type Hex } from "viem";

export interface X25519KeyPair {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}

export interface Recipient {
  id: string; // human-readable label, e.g. "risk", "auditor"
  publicKey: Uint8Array;
}

export interface WrappedKey {
  id: string;
  pub: Hex;
  iv: Hex;
  ct: Hex;
  tag: Hex;
}

export interface SealedEnvelope {
  v: 1;
  alg: "X25519-HKDF-SHA256-A256GCM";
  kind: string; // "intent" | "reasoning" | "decision-log" ...
  epk: Hex;
  iv: Hex;
  ct: Hex;
  tag: Hex;
  aad: Hex;
  recipients: WrappedKey[];
}

const INFO = new TextEncoder().encode("hspnet/v1/kek");

export function generateX25519(): X25519KeyPair {
  const secretKey = x25519.utils.randomPrivateKey();
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

export function x25519FromSeed(seed: Uint8Array): X25519KeyPair {
  // deterministic key derivation (agent keys derived from their EVM key + domain tag)
  const secretKey = sha256(seed);
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

function gcmEncrypt(key: Uint8Array, plaintext: Uint8Array, aad?: Uint8Array) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  if (aad) c.setAAD(aad);
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return { iv: new Uint8Array(iv), ct: new Uint8Array(ct), tag: new Uint8Array(c.getAuthTag()) };
}

function gcmDecrypt(key: Uint8Array, iv: Uint8Array, ct: Uint8Array, tag: Uint8Array, aad?: Uint8Array) {
  const d = createDecipheriv("aes-256-gcm", key, iv);
  if (aad) d.setAAD(aad);
  d.setAuthTag(tag);
  return new Uint8Array(Buffer.concat([d.update(ct), d.final()]));
}

function deriveKek(shared: Uint8Array, epk: Uint8Array, recipientPub: Uint8Array) {
  const salt = new Uint8Array(epk.length + recipientPub.length);
  salt.set(epk, 0);
  salt.set(recipientPub, epk.length);
  return hkdf(sha256, shared, salt, INFO, 32);
}

export function seal(kind: string, plaintext: Uint8Array | string, recipients: Recipient[], aad = ""): SealedEnvelope {
  if (recipients.length === 0) throw new Error("seal: no recipients");
  const body = typeof plaintext === "string" ? new TextEncoder().encode(plaintext) : plaintext;
  const aadBytes = new TextEncoder().encode(`${kind}|${aad}`);
  const cek = new Uint8Array(randomBytes(32));
  const eph = generateX25519();
  const enc = gcmEncrypt(cek, body, aadBytes);

  const wrapped: WrappedKey[] = recipients.map((r) => {
    const shared = x25519.getSharedSecret(eph.secretKey, r.publicKey);
    const kek = deriveKek(shared, eph.publicKey, r.publicKey);
    const w = gcmEncrypt(kek, cek);
    return { id: r.id, pub: bytesToHex(r.publicKey), iv: bytesToHex(w.iv), ct: bytesToHex(w.ct), tag: bytesToHex(w.tag) };
  });
  cek.fill(0);

  return {
    v: 1,
    alg: "X25519-HKDF-SHA256-A256GCM",
    kind,
    epk: bytesToHex(eph.publicKey),
    iv: bytesToHex(enc.iv),
    ct: bytesToHex(enc.ct),
    tag: bytesToHex(enc.tag),
    aad: bytesToHex(aadBytes),
    recipients: wrapped,
  };
}

export function open(env: SealedEnvelope, me: X25519KeyPair): Uint8Array {
  const myPub = bytesToHex(me.publicKey);
  const w = env.recipients.find((r) => r.pub.toLowerCase() === myPub.toLowerCase());
  if (!w) throw new Error("open: not a recipient of this envelope");
  const epk = hexToBytes(env.epk);
  const shared = x25519.getSharedSecret(me.secretKey, epk);
  const kek = deriveKek(shared, epk, me.publicKey);
  const cek = gcmDecrypt(kek, hexToBytes(w.iv), hexToBytes(w.ct), hexToBytes(w.tag));
  const pt = gcmDecrypt(cek, hexToBytes(env.iv), hexToBytes(env.ct), hexToBytes(env.tag), hexToBytes(env.aad));
  cek.fill(0);
  return pt;
}

export function openJson<T>(env: SealedEnvelope, me: X25519KeyPair): T {
  return JSON.parse(new TextDecoder().decode(open(env, me))) as T;
}

/** Canonical hash committed on-chain (sealedIntentHash / reasonsHash / encryptedLogHash). */
export function envelopeHash(env: SealedEnvelope): Hex {
  // fixed field order → byte-identical serialisation on every machine
  const canonical = JSON.stringify([
    env.v, env.alg, env.kind, env.epk, env.iv, env.ct, env.tag, env.aad,
    env.recipients.map((r) => [r.id, r.pub, r.iv, r.ct, r.tag]),
  ]);
  return keccak256(toBytes(canonical));
}

export function isRecipient(env: SealedEnvelope, pub: Uint8Array): boolean {
  const p = bytesToHex(pub).toLowerCase();
  return env.recipients.some((r) => r.pub.toLowerCase() === p);
}
