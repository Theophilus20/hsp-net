/**
 * ERC-5564 stealth addresses (scheme 1: secp256k1 with view tags).
 *
 * Every agent publishes a stealth meta-address (spendPub ‖ viewPub) in the AgentRegistry.
 * A payer derives a fresh one-time address per payment:
 *
 *   r ← random,  R = r·G                      (ephemeral key, announced on-chain)
 *   S = r·P_view,  s = keccak256(S)            (shared secret)
 *   viewTag = s[0]                             (lets the recipient skip 255/256 of announcements)
 *   P_stealth = P_spend + s·G  →  address
 *
 * The recipient scans announcements with its VIEW key and derives the spending key
 * p_stealth = p_spend + s (mod n). Observers cannot link payments to the agent, so an agent's
 * revenue stream (and therefore its strategy's profitability) stays private, while the view key
 * can be handed to an auditor for read-only disclosure.
 */
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes, getAddress, type Hex, type Address } from "viem";

const N = secp256k1.CURVE.n;
export const SCHEME_ID = 1n;

export interface StealthKeys {
  spendingKey: Uint8Array;
  viewingKey: Uint8Array;
  metaAddress: Hex; // 0x + 66 bytes
}

export interface StealthPayment {
  stealthAddress: Address;
  ephemeralPubKey: Hex; // compressed, 33 bytes
  viewTag: number;
}

function pubToAddress(pubUncompressed: Uint8Array): Address {
  const hash = keccak_256(pubUncompressed.slice(1));
  return getAddress(bytesToHex(hash.slice(12)));
}

function modN(b: Uint8Array): bigint {
  return BigInt(bytesToHex(b)) % N;
}

export function stealthKeysFromSeed(seed: Uint8Array): StealthKeys {
  const spendingKey = keccak_256(new Uint8Array([...seed, ...new TextEncoder().encode("hspnet/stealth/spend")]));
  const viewingKey = keccak_256(new Uint8Array([...seed, ...new TextEncoder().encode("hspnet/stealth/view")]));
  return { spendingKey, viewingKey, metaAddress: metaAddressOf(spendingKey, viewingKey) };
}

export function metaAddressOf(spendingKey: Uint8Array, viewingKey: Uint8Array): Hex {
  const sp = secp256k1.getPublicKey(spendingKey, true);
  const vp = secp256k1.getPublicKey(viewingKey, true);
  return bytesToHex(new Uint8Array([...sp, ...vp]));
}

export function parseMetaAddress(meta: Hex): { spendPub: Uint8Array; viewPub: Uint8Array } {
  const b = hexToBytes(meta);
  if (b.length !== 66) throw new Error("stealth meta-address must be 66 bytes");
  return { spendPub: b.slice(0, 33), viewPub: b.slice(33) };
}

export function generateStealthAddress(meta: Hex, ephemeralKey?: Uint8Array): StealthPayment {
  const { spendPub, viewPub } = parseMetaAddress(meta);
  const r = ephemeralKey ?? secp256k1.utils.randomPrivateKey();
  const R = secp256k1.getPublicKey(r, true);
  const S = secp256k1.getSharedSecret(r, viewPub, true);
  const s = keccak_256(S);
  const viewTag = s[0];
  const sG = secp256k1.ProjectivePoint.BASE.multiply(modN(s));
  const P = secp256k1.ProjectivePoint.fromHex(spendPub).add(sG);
  return { stealthAddress: pubToAddress(P.toRawBytes(false)), ephemeralPubKey: bytesToHex(R), viewTag };
}

/** Recipient-side scan: returns the stealth address if this announcement is ours, else null. */
export function checkStealthAddress(
  ephemeralPubKey: Hex,
  viewingKey: Uint8Array,
  spendPub: Uint8Array,
  viewTag?: number,
): Address | null {
  const S = secp256k1.getSharedSecret(viewingKey, hexToBytes(ephemeralPubKey), true);
  const s = keccak_256(S);
  if (viewTag !== undefined && s[0] !== viewTag) return null; // fast reject
  const P = secp256k1.ProjectivePoint.fromHex(spendPub).add(secp256k1.ProjectivePoint.BASE.multiply(modN(s)));
  return pubToAddress(P.toRawBytes(false));
}

/** Derives the private key controlling a stealth address (recipient only). */
export function computeStealthKey(ephemeralPubKey: Hex, viewingKey: Uint8Array, spendingKey: Uint8Array): Hex {
  const S = secp256k1.getSharedSecret(viewingKey, hexToBytes(ephemeralPubKey), true);
  const s = modN(keccak_256(S));
  const k = (BigInt(bytesToHex(spendingKey)) + s) % N;
  return `0x${k.toString(16).padStart(64, "0")}` as Hex;
}

/** ERC-5564 metadata: first byte is the view tag, followed by app data (here: mandateId). */
export function encodeMetadata(viewTag: number, mandateId: Hex): Hex {
  return `0x${viewTag.toString(16).padStart(2, "0")}${mandateId.slice(2)}` as Hex;
}

export function decodeMetadata(meta: Hex): { viewTag: number; mandateId: Hex } {
  return { viewTag: parseInt(meta.slice(2, 4), 16), mandateId: `0x${meta.slice(4, 68)}` as Hex };
}
