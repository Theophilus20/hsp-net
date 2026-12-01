import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { hexToBytes, keccak256, toBytes, type Address, type Hex, type PublicClient } from "viem";
import type { Bus, AgentRole, MandateView, MandateStage } from "../bus.js";
import type { Deployment, Wallet } from "../chain.js";
import type { MarketFeed } from "../market.js";
import type { HspPaymentService, StealthWallet } from "../hsp/payments.js";
import type { OpenRouterLLM } from "../llm/openrouter.js";
import type { PolicyProver } from "../zk/prover.js";
import type { PolicyTree } from "../crypto/poseidon.js";
import { x25519FromSeed, type X25519KeyPair, type SealedEnvelope } from "../crypto/envelope.js";
import { stealthKeysFromSeed } from "../crypto/stealth.js";
import { PATHS } from "../config.js";

export interface AgentIdentityFull {
  role: AgentRole;
  privateKey: Hex;
  wallet: Wallet;
  address: Address;
  enc: X25519KeyPair;
  stealth: StealthWallet;
}

/** The one user stack an agent set works for. Agents never read any other vault's contracts. */
export interface VaultTarget {
  id: number;
  owner: Address;
  vault: Address;
  governor: Address;
  registry: Address;
  guardian: Address;
  demo: boolean;
  createdBlock: bigint;
}

export interface Ctx {
  bus: Bus;
  target: VaultTarget;
  /** the owner's trading rules for this vault (mutated in place when the owner saves new ones) */
  strategy: import("./strategy.js").Strategy;
  pc: PublicClient;
  dep: Deployment;
  market: MarketFeed;
  pay: HspPaymentService;
  llm: OpenRouterLLM;
  prover: PolicyProver;
  tree: PolicyTree;
  ids: Record<string, AgentIdentityFull>;
  store: EncryptedStore;
  models: { signal: string; risk: string };
}

/** Privacy keys are derived from the agent's EVM key with domain separation. */
export function deriveAgentKeys(pk: Hex) {
  const seed = hexToBytes(keccak256(new Uint8Array([...hexToBytes(pk), ...toBytes("hspnet/v1/agent-privacy")])));
  return { enc: x25519FromSeed(seed), stealth: stealthKeysFromSeed(seed) };
}

/**
 * Encrypted data-availability store: every sealed envelope is persisted by its on-chain hash.
 * Only ciphertext is written. Swap for IPFS/Greenfield/S3 in production — the hash on-chain makes
 * the storage layer untrusted.
 */
export class EncryptedStore {
  constructor(private dir = resolve(PATHS.data, "envelopes")) {
    mkdirSync(this.dir, { recursive: true });
  }
  put(hash: Hex, env: SealedEnvelope, meta: Record<string, unknown> = {}) {
    writeFileSync(resolve(this.dir, `${hash}.json`), JSON.stringify({ hash, meta, envelope: env }));
  }
  get(hash: Hex): { hash: Hex; meta: Record<string, unknown>; envelope: SealedEnvelope } | null {
    const f = resolve(this.dir, `${hash}.json`);
    return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
  }
}

export class MandateTracker {
  private views = new Map<string, MandateView>();
  constructor(private bus: Bus, readonly vault?: Address) {}
  has(id: string) {
    return this.views.has(id);
  }
  update(id: string, stage: MandateStage, patch: Partial<MandateView> = {}) {
    const now = Date.now();
    const prev = this.views.get(id);
    const v: MandateView = { mandateId: id as Hex, txs: {}, createdAt: now, ...prev, ...patch, stage, updatedAt: now, vault: this.vault };
    if (patch.txs) v.txs = { ...(prev?.txs ?? {}), ...patch.txs };
    this.views.set(id, v);
    this.bus.publish("mandate.update", v);
    return v;
  }
  rename(localId: string, mandateId: Hex) {
    const v = this.views.get(localId);
    if (v) {
      this.views.delete(localId);
      this.views.set(mandateId, { ...v, mandateId, localId });
    }
  }
  all() {
    return [...this.views.values()].sort((a, b) => b.createdAt - a.createdAt);
  }
}

export function log(bus: Bus, role: AgentRole, level: "info" | "warn" | "error" | "success", msg: string, data?: unknown) {
  bus.publish("agent.log", { role, level, msg, data });
}

export const jsonBig = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));

export class Mutex {
  private p: Promise<void> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.p.then(fn, fn);
    this.p = next.then(() => undefined, () => undefined);
    return next;
  }
}
