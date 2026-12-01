import { useCallback, useEffect, useReducer, useRef } from "react";

export type Stage = "sealing" | "proving" | "proposed" | "paying" | "evaluating" | "approved" | "rejected" | "executing" | "executed" | "settled" | "failed" | "blocked";
export type Lens = "public" | "auditor";

export interface Mandate {
  mandateId: string;
  localId?: string;
  stage: Stage;
  commitment?: string;
  sealedIntentHash?: string;
  riskScore?: number;
  reasonsHash?: string;
  logHash?: string;
  txs: Record<string, string>;
  provingMs?: number;
  note?: string;
  pair?: string;
  amountIn?: string;
  amountOut?: string;
  createdAt: number;
  updatedAt: number;
  vault?: string;
}

export interface Payment {
  from: string; to: string; usd: string; memo: string; payTo: string; payer: string; status: string;
  txHash: string; flowId: string; paymentRequestId: string; receiptHash: string; mandateId?: string; ts: number;
}

export interface JournalEntry { index: number; head: string; prevHead: string; mandateId: string; kind: string; payloadHash: string; timestamp: number; txHash: string }

export interface RiskState {
  nav: number; dayOpenNav: number; drawdownBps: number; tradesToday: number; paused: boolean;
  policy: Record<string, number>; policyEpoch: number; positions: Record<string, { amount: number; valueUsd: number }>;
  lowGas?: boolean;
}

export interface Strategy { appetite: 1 | 2 | 3 | 4 | 5; stopLossPct: number; takeProfitPct: number; maxPositionPct: number; custom?: boolean }

/** One user's stack as the server reports it (GET /api/vaults). */
export interface VaultSummary {
  id: number; ownerIndex?: number; owner: string; vault: string; governor: string; registry: string; guardian: string;
  demo: boolean; hosted: boolean; autopilot: boolean; lowGas: boolean; createdBlock: string;
  agents: Record<string, { address: string; encPub: string; stealthMeta: string; stealthNotes: number }>;
  state: RiskState | null; mandates: number;
  strategy: Strategy;
  positions: Array<{ symbol: string; amount: number; valueUsd: number; entry: number | null; price: number; pnlPct: number | null; stop: number | null; target: number | null }>;
  economy: Record<string, { earnedUsd: number; paidUsd: number; stealthAddresses: number }>;
}

export interface LogLine { ts: number; role: string; level: "info" | "warn" | "error" | "success"; msg: string; vault?: string }
export interface ApprovalReq { id: string; stage: string; payer: string; payTo: string; tokenTotalRaw: string; usd: string; memo: string }
export interface RawEvent { type: string; ts: number; data: any }

export interface State {
  connected: boolean;
  meta: any;
  /** the vault every panel shows — events tagged with another vault never reach the panels */
  vault?: string;
  mandates: Record<string, Mandate>;
  payments: Payment[];
  journal: JournalEntry[];
  risk?: RiskState;
  navSeries: Array<{ ts: number; nav: number }>;
  logs: LogLine[];
  economy: Record<string, { earnedUsd: number; paidUsd: number; stealthAddresses: number }>;
  zk: { ok: number; blocked: number; samples: number[] };
  approvals: ApprovalReq[];
  scenario?: { name: string; phase: string; outcome?: string; startedAt?: number };
  scenarioResults: Record<string, { outcome: string; at: number; mandateId?: string }>;
  active: Record<string, number>; // node id → last activity
}

const initial: State = {
  connected: false, meta: null, mandates: {}, payments: [], journal: [], navSeries: [], logs: [], economy: {},
  zk: { ok: 0, blocked: 0, samples: [] }, approvals: [], scenarioResults: {}, active: {},
};

type Action =
  | { type: "event"; ev: RawEvent }
  | { type: "select"; vault: string }
  | { type: "meta"; meta: any }
  | { type: "conn"; v: boolean }
  | { type: "approvalDone"; id: string };

const STAGE_NODE: Partial<Record<Stage, string>> = {
  sealing: "signal", proving: "signal", proposed: "governor", paying: "signal", evaluating: "risk", approved: "governor", rejected: "governor",
  executing: "execution", executed: "vault", settled: "governor", blocked: "signal", failed: "governor",
};

const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
/** an event belongs to the selected vault if it is untagged (global) or tagged with that vault */
const mine = (s: State, data: any) => !data?.vault || same(data.vault, s.vault);

function reduce(s: State, a: Action): State {
  if (a.type === "conn") return { ...s, connected: a.v };
  if (a.type === "select") {
    if (same(a.vault, s.vault)) return s;
    // drop everything vault-specific; the hook replays meta + buffered history for the new vault
    return { ...initial, connected: s.connected, meta: s.meta, vault: a.vault };
  }
  if (a.type === "approvalDone") return { ...s, approvals: s.approvals.filter((x) => x.id !== a.id) };
  if (a.type === "meta") {
    const vault = s.vault ?? a.meta.deployment?.contracts?.vault;
    const v = (a.meta.vaults as VaultSummary[] | undefined)?.find((x) => same(x.vault, vault));
    const mandates: Record<string, Mandate> = {};
    for (const m of a.meta.mandates ?? []) if (!m.vault || same(m.vault, vault)) mandates[m.mandateId] = m;
    for (const m of Object.values(mandates)) if (m.localId) delete mandates[m.localId];
    const journal = a.meta.journals?.[v?.vault ?? ""] ?? (v?.demo ? a.meta.journal : []) ?? [];
    return {
      ...s, meta: a.meta, vault,
      mandates: { ...mandates, ...s.mandates },
      journal: mergeJournal(s.journal, journal),
      economy: Object.keys(s.economy).length ? s.economy : v?.economy ?? {},
      risk: s.risk ?? v?.state ?? undefined,
    };
  }
  const { type, ts, data } = a.ev;
  if (!mine(s, data)) return s;
  switch (type) {
    case "mandate.update": {
      const mandates = { ...s.mandates };
      if (data.localId) delete mandates[data.localId];
      mandates[data.mandateId] = data;
      const node = STAGE_NODE[data.stage as Stage];
      return { ...s, mandates, active: node ? { ...s.active, [node]: ts } : s.active };
    }
    case "payment.update":
      if (s.payments.some((p) => p.flowId === data.flowId)) return s;
      return { ...s, payments: [data, ...s.payments].slice(0, 300), active: { ...s.active, [data.from]: ts, [data.to]: ts } };
    case "journal.entry":
      return { ...s, journal: mergeJournal(s.journal, [data]) };
    case "risk.state":
      return { ...s, risk: data, navSeries: [...s.navSeries, { ts, nav: data.nav }].slice(-300) };
    case "agent.log":
      return { ...s, logs: [{ ts, role: data.role, level: data.level, msg: data.msg, vault: data.vault }, ...s.logs].slice(0, 400) };
    case "economy.update":
      return { ...s, economy: data };
    case "zk.proof":
      return { ...s, zk: { ok: s.zk.ok + (data.ok ? 1 : 0), blocked: s.zk.blocked + (data.ok ? 0 : 1), samples: data.ok ? [...s.zk.samples, data.provingMs].slice(-60) : s.zk.samples } };
    case "approval.request":
      return { ...s, approvals: [...s.approvals, data] };
    case "scenario": {
      if (data.phase === "start") return { ...s, scenario: { ...data, startedAt: ts } };
      const startedAt = s.scenario?.startedAt ?? ts - 60_000;
      const created = Object.values(s.mandates).filter((m) => m.createdAt >= startedAt - 500).sort((x, y) => y.createdAt - x.createdAt)[0];
      return { ...s, scenario: data, scenarioResults: { ...s.scenarioResults, [data.name]: { outcome: data.outcome, at: ts, mandateId: created?.mandateId } } };
    }
    default:
      return s;
  }
}

function mergeJournal(a: JournalEntry[], b: JournalEntry[]) {
  if (!b.length) return a;
  const map = new Map(a.map((j) => [j.index, j]));
  for (const j of b) map.set(j.index, j);
  return [...map.values()].sort((x, y) => x.index - y.index).slice(-400);
}

export function useSociety() {
  const [state, dispatch] = useReducer(reduce, initial);
  const listeners = useRef(new Set<(e: RawEvent) => void>());
  const buffer = useRef<RawEvent[]>([]); // recent events, so switching vaults repaints instantly
  const metaRef = useRef<any>(null);
  // who is looking + which vault: the server only returns the demo vault and the viewer's OWN vaults
  const viewer = useRef<{ owner?: string; vault?: string }>({});
  const stateUrl = () => {
    const q = new URLSearchParams();
    if (viewer.current.owner) q.set("owner", viewer.current.owner);
    if (viewer.current.vault) q.set("vault", viewer.current.vault);
    const qs = q.toString();
    return `/api/state${qs ? `?${qs}` : ""}`;
  };

  useEffect(() => {
    let alive = true;
    let retry: ReturnType<typeof setTimeout>;
    let ws: WebSocket | null = null;
    let lastTs = 0; // replayed history and live events are de-duplicated by timestamp
    const apply = (ev: RawEvent) => {
      if (ev.ts < lastTs) return false;
      lastTs = ev.ts;
      buffer.current.push(ev);
      if (buffer.current.length > 3000) buffer.current.splice(0, buffer.current.length - 3000);
      dispatch({ type: "event", ev });
      return true;
    };
    const loadMeta = () => fetch(stateUrl()).then((r) => r.json()).then((m) => { metaRef.current = m; if (alive) dispatch({ type: "meta", meta: m }); }).catch(() => undefined);
    const loadHistory = () => fetch("/api/events?n=800").then((r) => r.json()).then((evs: RawEvent[]) => alive && evs.forEach((ev) => { if (ev.ts > lastTs) apply(ev); })).catch(() => undefined);
    // meta first (it fixes which vault is shown), then history — paint without waiting for the socket
    loadMeta().then(loadHistory);
    const connect = () => {
      ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      ws.onopen = () => {
        dispatch({ type: "conn", v: true });
        loadMeta();
        loadHistory(); // fills any gap while disconnected
      };
      ws.onmessage = (m) => {
        const ev = JSON.parse(m.data) as RawEvent;
        if (ev.type === "hello") return;
        if (apply(ev)) listeners.current.forEach((fn) => fn(ev));
      };
      ws.onclose = () => {
        dispatch({ type: "conn", v: false });
        if (alive) retry = setTimeout(connect, 1500);
      };
    };
    connect();
    const t = setInterval(loadMeta, 6000);
    return () => {
      alive = false;
      clearInterval(t);
      clearTimeout(retry);
      ws?.close();
    };
  }, []);

  const onEvent = useCallback((fn: (e: RawEvent) => void) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);
  const refresh = useCallback(() => fetch(stateUrl()).then((r) => r.json()).then((m) => { metaRef.current = m; dispatch({ type: "meta", meta: m }); return m; }), []);
  /** show another vault: reset, then rebuild from that vault's state + buffered events */
  const select = useCallback(async (vault: string) => {
    viewer.current.vault = vault;
    dispatch({ type: "select", vault });
    const m = await fetch(stateUrl()).then((r) => r.json()).catch(() => metaRef.current);
    if (m) {
      metaRef.current = m;
      dispatch({ type: "meta", meta: m });
    }
    for (const ev of buffer.current) dispatch({ type: "event", ev });
  }, []);
  /** the connected wallet (or none): decides which vaults the server sends us */
  const setViewer = useCallback((owner?: string | null) => {
    if ((owner ?? undefined) === viewer.current.owner) return;
    viewer.current.owner = owner ?? undefined;
    void refresh();
  }, [refresh]);

  return { state, dispatch, onEvent, refresh, select, setViewer };
}

let authToken: string | null = null;
export const setAuthToken = (t: string | null) => (authToken = t);

async function post(path: string, body?: unknown) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(authToken ? { authorization: `Bearer ${authToken}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
}

const getJson = async (path: string) => {
  const r = await fetch(path, { headers: authToken ? { authorization: `Bearer ${authToken}` } : {} });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j;
};

export const api = {
  /** runs on the caller's own vault when `vault` is given (owner only), otherwise on the public demo vault */
  scenario: (name: string, vault?: string) => post(`/api/scenario/${name}`, vault ? { vault } : {}),
  autopilot: (vault: string, on: boolean) => post(`/api/vaults/${vault}/autopilot`, { on }),
  strategy: (vault: string, s: Strategy) => post(`/api/vaults/${vault}/strategy`, s),
  provision: (owner: string) => getJson(`/api/provision?owner=${owner}`),
  vault: (vault: string) => getJson(`/api/vaults/${vault}`),
  /** the owner's own auditor view key (owner-only on the server) */
  auditorKey: (vault: string) => getJson(`/api/vaults/${vault}/auditor-key`).then((j) => j.key as string),
  autotrade: (on: boolean) => post(`/api/autotrade`, { on }),
  approve: (id: string, ok: boolean) => post(`/api/approve/${id}`, { ok }),
  /** ciphertext only — decryption happens in the browser with the auditor view key */
  sealed: (id: string) => fetch(`/api/sealed/${encodeURIComponent(id)}`).then((r) => r.json()),
  demoKey: () => fetch(`/api/auditor/demo-key`, { headers: authToken ? { authorization: `Bearer ${authToken}` } : {} }).then(async (r) => {
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    return j.key as string;
  }),
  journal: () => fetch(`/api/journal`).then((r) => r.json()),
};

// ───────── formatting ─────────
export const short = (h?: string, n = 6) => (h ? `${h.slice(0, n + 2)}…${h.slice(-4)}` : "—");
export const usd = (n: number, d = 0) =>
  `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
export const num = (n: number | string, d = 4) => Number(n).toLocaleString("en-US", { maximumFractionDigits: d });
export const ago = (ts: number) => {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
};

export function explorerFor(chainId?: number) {
  if (chainId === 177) return "https://hsk.blockscout.com";
  if (chainId === 133) return "https://testnet-explorer.hskchain.net";
  return undefined;
}

export const BAD_STAGES: Stage[] = ["rejected", "failed", "blocked"];
export const LIFECYCLE = ["Sealed", "Proven", "Paid", "Attested", "Executed", "Settled"] as const; // keys: lc_*

/** Index of the lifecycle step a mandate reached, and where it was stopped (if it was). */
export type GateKey = "gateZk" | "gateRisk" | "gateVault" | "gateSettlement" | "gateGovernor";
export function progress(m: Mandate): { reached: number; stoppedAt?: number; gate?: GateKey } {
  const order: Record<Stage, number> = {
    sealing: 0, proving: 0, proposed: 1, paying: 1, evaluating: 2, approved: 3, executing: 3, executed: 4, settled: 5, rejected: 2, blocked: 0, failed: 0,
  };
  if (m.stage === "blocked") return { reached: -1, stoppedAt: 1, gate: "gateZk" };
  if (m.stage === "rejected") return { reached: 2, stoppedAt: 3, gate: "gateRisk" };
  if (m.stage === "failed") {
    const n = (m.note ?? "").toLowerCase();
    if (n.includes("vault") || n.includes("cancelled")) return { reached: 3, stoppedAt: 4, gate: "gateVault" };
    if (n.includes("settlement")) return { reached: 4, stoppedAt: 5, gate: "gateSettlement" };
    if (n.includes("risk:")) return { reached: 2, stoppedAt: 3, gate: "gateRisk" };
    return { reached: 0, stoppedAt: 1, gate: "gateGovernor" };
  }
  return { reached: order[m.stage] };
}

export interface TokenInfo { address: string; decimals: number; symbol: string }
export function tokenBy(addr: string, tokens?: Record<string, TokenInfo>) {
  if (!tokens) return undefined;
  return Object.values(tokens).find((t) => t.address.toLowerCase() === addr.toLowerCase());
}
export function fromRaw(raw: string | number | bigint, decimals: number) {
  const s = BigInt(raw).toString().padStart(decimals + 1, "0");
  return Number(`${s.slice(0, -decimals) || "0"}.${s.slice(-decimals)}`);
}
