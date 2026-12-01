/**
 * In-browser opening of HSP-Net sealed envelopes (mirror of agents/src/crypto/envelope.ts).
 * The auditor's X25519 view key stays in this tab (sessionStorage only) — the server only ever
 * hands out ciphertext.
 */
import { x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha256";

export interface SealedEnvelope {
  v: 1;
  alg: string;
  kind: string;
  epk: string;
  iv: string;
  ct: string;
  tag: string;
  aad: string;
  recipients: Array<{ id: string; pub: string; iv: string; ct: string; tag: string }>;
}

const INFO = new TextEncoder().encode("hspnet/v1/kek");
const hex = (h: string) => {
  const s = h.replace(/^0x/, "");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const toHex = (b: Uint8Array) => "0x" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const cat = (a: Uint8Array, b: Uint8Array) => {
  const o = new Uint8Array(a.length + b.length);
  o.set(a, 0);
  o.set(b, a.length);
  return o;
};

async function gcmOpen(key: Uint8Array, iv: Uint8Array, ct: Uint8Array, tag: Uint8Array, aad?: Uint8Array) {
  const k = await crypto.subtle.importKey("raw", key as BufferSource, "AES-GCM", false, ["decrypt"]);
  const params: AesGcmParams = { name: "AES-GCM", iv: iv as BufferSource, tagLength: 128 };
  if (aad) params.additionalData = aad as BufferSource;
  return new Uint8Array(await crypto.subtle.decrypt(params, k, cat(ct, tag) as BufferSource));
}

export class ViewKey {
  readonly publicKey: Uint8Array;
  constructor(private secret: Uint8Array) {
    if (secret.length !== 32) throw new Error("an X25519 view key is 32 bytes (64 hex characters)");
    this.publicKey = x25519.getPublicKey(secret);
  }
  static fromHex(h: string) {
    return new ViewKey(hex(h.trim()));
  }
  get publicHex() {
    return toHex(this.publicKey);
  }

  canOpen(env?: SealedEnvelope | null) {
    if (!env) return false;
    const me = this.publicHex.toLowerCase();
    return env.recipients.some((r) => r.pub.toLowerCase() === me);
  }

  async open<T = unknown>(env: SealedEnvelope): Promise<T> {
    const me = this.publicHex.toLowerCase();
    const w = env.recipients.find((r) => r.pub.toLowerCase() === me);
    if (!w) throw new Error("this view key is not a recipient of the envelope");
    const epk = hex(env.epk);
    const shared = x25519.getSharedSecret(this.secret, epk);
    const kek = hkdf(sha256, shared, cat(epk, this.publicKey), INFO, 32);
    const cek = await gcmOpen(kek, hex(w.iv), hex(w.ct), hex(w.tag));
    const pt = await gcmOpen(cek, hex(env.iv), hex(env.ct), hex(env.tag), hex(env.aad));
    cek.fill(0);
    return JSON.parse(new TextDecoder().decode(pt)) as T;
  }
}

const SS_KEY = "hspnet.viewkey";
export const viewKeyStore = {
  load(): ViewKey | null {
    try {
      const h = sessionStorage.getItem(SS_KEY);
      return h ? ViewKey.fromHex(h) : null;
    } catch {
      return null;
    }
  },
  save(h: string) {
    const k = ViewKey.fromHex(h);
    sessionStorage.setItem(SS_KEY, h.trim());
    return k;
  },
  clear() {
    sessionStorage.removeItem(SS_KEY);
  },
};
