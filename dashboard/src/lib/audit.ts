import { useEffect, useState } from "react";
import { api } from "../store";
import type { SealedEnvelope, ViewKey } from "./crypto";

export interface Opened<T = any> {
  kind: string;
  recipients: string[];
  plaintext: T;
}
export interface Audit {
  intent?: Opened | null;
  riskReasons?: Opened | null;
  decisionLog?: Opened | null;
  error?: string;
}

const cache = new Map<string, Audit>();

async function openOne(env: SealedEnvelope | null, key: ViewKey): Promise<Opened | null> {
  if (!env) return null;
  if (!key.canOpen(env)) return null;
  return { kind: env.kind, recipients: env.recipients.map((r) => r.id), plaintext: await key.open(env) };
}

/** Fetches sealed ciphertext for a mandate and opens it in the browser with the auditor view key. */
export async function auditMandate(id: string, key: ViewKey, version = ""): Promise<Audit> {
  const ck = `${id}:${version}:${key.publicHex}`;
  if (cache.has(ck)) return cache.get(ck)!;
  try {
    const s = await api.sealed(id);
    const out: Audit = {
      intent: await openOne(s.intent, key),
      riskReasons: await openOne(s.riskReasons, key),
      decisionLog: await openOne(s.decisionLog, key),
    };
    cache.set(ck, out);
    return out;
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export function useAudit(id: string | undefined, key: ViewKey | null, enabled: boolean, version = "") {
  const [a, setA] = useState<Audit | null>(null);
  useEffect(() => {
    setA(null);
    if (!id || !key || !enabled) return;
    let live = true;
    auditMandate(id, key, version).then((r) => live && setA(r));
    return () => {
      live = false;
    };
  }, [id, key, enabled, version]);
  return a;
}
