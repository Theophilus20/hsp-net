/**
 * Event bus — the off-chain message layer of the agent society.
 *
 * Agents exchange ONLY sealed envelopes and public references over the bus; everything that
 * matters economically is anchored on-chain (commitments, attestations, receipts, journal).
 * Every event is also streamed to the dashboard over WebSocket.
 */
import { EventEmitter } from "node:events";
import type { Hex, Address } from "viem";
import type { SealedEnvelope } from "./crypto/envelope.js";

export type AgentRole = "signal" | "risk" | "execution" | "settlement" | "auditor" | "guardian" | "treasury" | "system";

export interface BusEvents {
  "agent.log": { role: AgentRole; level: "info" | "warn" | "error" | "success"; msg: string; data?: unknown };
  "intent.sealed": { mandateId: Hex; envelope: SealedEnvelope; sealedIntentHash: Hex; feeReceipt?: PaymentReceipt; thesisEnvelope?: SealedEnvelope };
  "mandate.update": MandateView;
  "payment.update": PaymentView;
  "journal.entry": { index: number; head: Hex; prevHead: Hex; mandateId: Hex; kind: string; payloadHash: Hex; timestamp: number; txHash: Hex };
  "zk.proof": { mandateId?: Hex; provingMs: number; ok: boolean; reason?: string; publicSignals?: string[] };
  "market.tick": MarketTick;
  "risk.state": RiskStateView;
  "economy.update": Record<string, { earnedUsd: number; paidUsd: number; stealthAddresses: number }>;
  "scenario": { name: string; phase: "start" | "end"; outcome?: string };
  "approval.request": { id: string; stage: "sign" | "submit"; payer: Address; payTo: Address; tokenTotalRaw: string; usd: string; memo: string };
}

export interface PaymentReceipt {
  flowId: string;
  paymentRequestId: string;
  txHash: Hex | "";
  status: string;
  payTo: Address;
  payer: Address;
  usd: string;
  tokenTotalRaw: string;
  receiptHash: Hex;
  ephemeralPubKey?: Hex;
  viewTag?: number;
}

export interface PaymentView extends PaymentReceipt {
  from: AgentRole;
  to: AgentRole;
  memo: string;
  mandateId?: Hex;
  ts: number;
}

export type MandateStage = "sealing" | "proving" | "proposed" | "paying" | "evaluating" | "approved" | "rejected" | "executing" | "executed" | "settled" | "failed" | "blocked";

export interface MandateView {
  mandateId: Hex | `local-${string}`;
  stage: MandateStage;
  commitment?: string;
  sealedIntentHash?: Hex;
  riskScore?: number;
  reasonsHash?: Hex;
  logHash?: Hex; // decision log sealed to the auditor
  localId?: string; // pre-chain id this mandate was tracked under
  txs: Record<string, Hex>;
  provingMs?: number;
  note?: string;
  pair?: string; // only revealed after execution
  amountIn?: string;
  amountOut?: string;
  updatedAt: number;
  createdAt: number;
  vault?: Address;
}

export interface MarketTick {
  ts: number;
  prices: Record<string, number>;
  twap: Record<string, number>;
  vol: Record<string, number>;
  z: Record<string, number>;
}

export interface RiskStateView {
  nav: number;
  dayOpenNav: number;
  drawdownBps: number;
  tradesToday: number;
  paused: boolean;
  policy: Record<string, number>;
  policyEpoch: number;
  positions: Record<string, { amount: number; valueUsd: number }>;
  lowGas?: boolean;
}

export class Bus extends EventEmitter {
  private history: Array<{ type: string; ts: number; data: unknown }> = [];
  constructor(private maxHistory = 2000) {
    super();
    this.setMaxListeners(100);
  }
  publish<K extends keyof BusEvents>(type: K, data: BusEvents[K]) {
    const ev = { type, ts: Date.now(), data };
    this.history.push(ev);
    if (this.history.length > this.maxHistory) this.history.splice(0, this.history.length - this.maxHistory);
    this.emit(type, data);
    this.emit("*", ev);
  }
  subscribe<K extends keyof BusEvents>(type: K, fn: (d: BusEvents[K]) => void) {
    this.on(type, fn);
    return () => this.off(type, fn);
  }
  recent(n = 500) {
    return this.history.slice(-n);
  }
}

/**
 * A view of the bus that stamps every event with the vault it belongs to. Each user's agent set
 * publishes through its own tagged bus, so no event can be attributed to the wrong user.
 */
export function taggedBus(base: Bus, vault: Address): Bus {
  const t = Object.create(base) as Bus;
  t.publish = ((type: keyof BusEvents, data: object) => base.publish(type, { ...data, vault } as never)) as Bus["publish"];
  t.subscribe = base.subscribe.bind(base);
  t.recent = base.recent.bind(base);
  return t;
}
