/**
 * Strategy engine — the owner's trading rules for ONE vault.
 *
 *   risk appetite (1–5) → risk budget per trade (% of NAV you accept losing if the stop is hit)
 *   position size       = risk budget ÷ stop-loss distance        (classic risk-based sizing)
 *                         × signal strength × volatility damping, capped by maxPositionPct
 *                         and by the vault's on-chain maxPositionBps
 *   stop-loss           = exit a position when price ≤ entry × (1 − stopLossPct)
 *   take-profit         = exit a position when price ≥ entry × (1 + takeProfitPct)
 *
 * These are agent instructions. The hard limits (position cap, slippage floor, daily drawdown
 * breaker, cooldown, trade count) are enforced on-chain by the vault regardless of what is set here.
 * Entry prices come from the vault's own SwapExecuted events, so they survive restarts.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { PATHS } from "../config.js";

export interface Strategy {
  appetite: 1 | 2 | 3 | 4 | 5;
  stopLossPct: number;
  takeProfitPct: number;
  maxPositionPct: number;
  custom?: boolean; // set by the owner (otherwise derived from the vault's risk profile)
}

/** % of NAV risked per trade at each appetite level */
export const APPETITE_RISK_PCT: Record<Strategy["appetite"], number> = { 1: 0.5, 2: 1, 3: 1.5, 4: 2.5, 5: 4 };

/** Defaults follow the on-chain risk profile chosen at vault creation. */
export function defaultStrategy(policy?: Record<string, number>): Strategy {
  const cap = policy?.maxPositionBps ?? 1500;
  if (cap <= 800) return { appetite: 2, stopLossPct: 5, takeProfitPct: 10, maxPositionPct: Math.min(6, cap / 100) };
  if (cap <= 1500) return { appetite: 3, stopLossPct: 8, takeProfitPct: 15, maxPositionPct: Math.min(12, cap / 100) };
  return { appetite: 4, stopLossPct: 12, takeProfitPct: 25, maxPositionPct: Math.min(20, cap / 100) };
}

export function validateStrategy(x: Partial<Strategy>): Strategy {
  const n = (v: unknown, lo: number, hi: number, name: string) => {
    const f = Number(v);
    if (!Number.isFinite(f) || f < lo || f > hi) throw Object.assign(new Error(`${name} must be between ${lo} and ${hi}`), { status: 400 });
    return Math.round(f * 100) / 100;
  };
  return {
    appetite: n(x.appetite, 1, 5, "appetite") as Strategy["appetite"],
    stopLossPct: n(x.stopLossPct, 1, 50, "stopLossPct"),
    takeProfitPct: n(x.takeProfitPct, 2, 300, "takeProfitPct"),
    maxPositionPct: n(x.maxPositionPct, 1, 100, "maxPositionPct"),
    custom: true,
  };
}

/** Risk-based position size in USD. */
export function sizeUsd(navUsd: number, s: Strategy, onchainCapBps: number, strength: number, volPerTick: number) {
  const riskBudget = (navUsd * APPETITE_RISK_PCT[s.appetite]) / 100;
  const raw = riskBudget / (s.stopLossPct / 100);
  const scaled = (raw * (0.5 + 0.5 * Math.max(0, Math.min(1, strength)))) / Math.max(1, volPerTick * 200);
  const cap = (navUsd * Math.min(s.maxPositionPct, (onchainCapBps / 100) * 0.9)) / 100;
  return Math.max(0, Math.min(scaled, cap, 39_000)); // 39k: below the $40k per-trade ZK cap
}

/** Average-cost book per token, rebuilt from the vault's SwapExecuted events. */
export class CostBasis {
  private book = new Map<string, { qty: number; costUsd: number }>();
  apply(base: string, tokenIn: string, tokenOut: string, amountIn: number, amountOut: number) {
    const b = base.toLowerCase();
    if (tokenIn.toLowerCase() === b) {
      const e = this.book.get(tokenOut.toLowerCase()) ?? { qty: 0, costUsd: 0 };
      e.qty += amountOut;
      e.costUsd += amountIn;
      this.book.set(tokenOut.toLowerCase(), e);
    } else if (tokenOut.toLowerCase() === b) {
      const e = this.book.get(tokenIn.toLowerCase());
      if (!e || e.qty <= 0) return;
      const sold = Math.min(amountIn, e.qty);
      e.costUsd -= (e.costUsd / e.qty) * sold;
      e.qty -= sold;
      if (e.qty <= 1e-12) this.book.delete(tokenIn.toLowerCase());
    }
  }
  entry(token: string) {
    const e = this.book.get(token.toLowerCase());
    return e && e.qty > 0 ? e.costUsd / e.qty : undefined;
  }
}

/** Owner settings, persisted (ciphertext-free: they are trading rules, not secrets). */
export class StrategyStore {
  private file = resolve(PATHS.data, "strategies.json");
  private data: Record<string, Strategy> = {};
  constructor() {
    mkdirSync(PATHS.data, { recursive: true });
    if (existsSync(this.file)) this.data = JSON.parse(readFileSync(this.file, "utf8"));
  }
  get(vault: string) {
    return this.data[vault.toLowerCase()];
  }
  set(vault: string, s: Strategy) {
    this.data[vault.toLowerCase()] = s;
    writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }
}
