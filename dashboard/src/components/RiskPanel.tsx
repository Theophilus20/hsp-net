import { useRef, useState } from "react";
import { useSettings } from "../lib/settings";
import type { RiskState } from "../store";
import { usd } from "../store";

/** Vault NAV — single series line; crosshair + tooltip hover layer. */
export function NavChart({ series }: { series: Array<{ ts: number; nav: number }> }) {
  const { t } = useSettings();
  const ref = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = 560, H = 168, P = { l: 58, r: 10, t: 12, b: 20 };
  if (series.length < 2) return <div className="chart-empty">{t("sampling")}</div>;
  const ys = series.map((d) => d.nav);
  const lo = Math.min(...ys), hi = Math.max(...ys);
  const pad = Math.max((hi - lo) * 0.18, hi * 0.0004);
  const y0 = lo - pad, y1 = hi + pad;
  const t0 = series[0].ts, t1 = series[series.length - 1].ts;
  const x = (t: number) => P.l + ((t - t0) / Math.max(1, t1 - t0)) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - (v - y0) / (y1 - y0)) * (H - P.t - P.b);
  const line = series.map((p, i) => `${i ? "L" : "M"}${x(p.ts).toFixed(1)},${y(p.nav).toFixed(1)}`).join("");
  const area = `${line}L${x(t1)},${H - P.b}L${x(t0)},${H - P.b}Z`;
  const ticks = [0.2, 0.5, 0.8].map((f) => y0 + (y1 - y0) * f);
  const h = hover !== null ? series[hover] : null;
  const first = series[0].nav, last = series[series.length - 1].nav;

  const move = (e: React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 1; i < series.length; i++) if (Math.abs(x(series[i].ts) - px) < Math.abs(x(series[best].ts) - px)) best = i;
    setHover(best);
  };

  return (
    <div className="chart-wrap">
      <div className="chart-head">
        <span className="muted">{t("navSession")}</span>
        <span className={`delta ${last >= first ? "up" : "down"}`}>{last >= first ? "▲" : "▼"} {usd(last - first, 2)} {first > 0 ? `(${(((last - first) / first) * 100).toFixed(2)}%)` : ""}</span>
      </div>
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="chart" onMouseMove={move} onMouseLeave={() => setHover(null)} role="img" aria-label="vault NAV over the session">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} className="gridline" />
            <text x={P.l - 8} y={y(t) + 3} className="axis" textAnchor="end">{usd(t)}</text>
          </g>
        ))}
        <path d={area} className="nav-area" />
        <path d={line} className="nav-line" />
        {h && (
          <g>
            <line x1={x(h.ts)} x2={x(h.ts)} y1={P.t} y2={H - P.b} className="crosshair" />
            <circle cx={x(h.ts)} cy={y(h.nav)} r={4.5} className="nav-dot" />
          </g>
        )}
      </svg>
      {h && (
        <div className="tooltip" style={{ left: `${(x(h.ts) / W) * 100}%` }}>
          <span className="muted">{new Date(h.ts).toLocaleTimeString()}</span>
          <b className="mono">{usd(h.nav, 2)}</b>
        </div>
      )}
    </div>
  );
}

function Limit({ label, value, limit, fmt, invert = false }: { label: string; value: number; limit: number; fmt: (n: number) => string; invert?: boolean }) {
  const pct = Math.max(0, Math.min(100, (value / Math.max(limit, 1e-9)) * 100));
  const tone = invert ? "neutral" : pct > 80 ? "critical" : pct > 50 ? "warning" : "good";
  return (
    <div className="limit">
      <div className="limit-top"><span>{label}</span><span className="mono">{fmt(value)} <span className="muted">/ {fmt(limit)}</span></span></div>
      <div className="bar"><div className={`fill ${tone}`} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export function RiskPanel({ r, series }: { r?: RiskState; series: Array<{ ts: number; nav: number }> }) {
  const { t } = useSettings();
  if (!r) return <div className="empty">waiting for vault state…</div>;
  const pol = r.policy;
  const pos = Object.entries(r.positions).sort((a, b) => b[1].valueUsd - a[1].valueUsd);
  const total = pos.reduce((s, [, p]) => s + p.valueUsd, 0) || 1;
  const largest = pos.filter(([k]) => k !== "USDC")[0];
  return (
    <div className="risk">
      <div className="risk-main">
      <div className="risk-hero">
        <div>
          <span className="eyebrow">{t("nav")}</span>
          <div className="hero-num">{usd(r.nav, 0)}</div>
        </div>
        <div className={`sys ${r.paused ? "paused" : "live"}`}>
          <span className="sys-dot" />{r.paused ? t("tradingPaused") : t("tradingOn")}
          <span className="muted"> · {t("policyEpoch")} #{r.policyEpoch}</span>
        </div>
      </div>
      <NavChart series={series} />
      </div>
      <div className="risk-side">
      <div className="limits">
        <Limit label={t("drawdown")} value={r.drawdownBps / 100} limit={pol.maxDailyDrawdownBps / 100} fmt={(n) => `${n.toFixed(2)}%`} />
        <Limit label={t("tradesToday")} value={r.tradesToday} limit={pol.maxTradesPerDay} fmt={(n) => String(Math.round(n))} />
        <Limit label={`${t("largest")}${largest ? ` (${largest[0]})` : ""}`} value={largest ? (largest[1].valueUsd / total) * 100 : 0} limit={100} fmt={(n) => `${n.toFixed(1)}%`} invert />
      </div>
      <div className="policy-grid">
        <div><span>{t("maxTrade")}</span><b>{(pol.maxPositionBps / 100).toFixed(0)}% NAV</b></div>
        <div><span>{t("maxSlip")}</span><b>{(pol.maxSlippageBps / 100).toFixed(2)}%</b></div>
        <div><span>{t("riskFloor")}</span><b>{pol.minRiskScore}</b></div>
        <div><span>{t("cooldown")}</span><b>{pol.cooldownSeconds}s</b></div>
      </div>
      <div className="alloc" aria-label="allocation">
        {pos.map(([sym, p]) => (
          <div key={sym} className="alloc-row" title={`${sym}: ${p.amount.toLocaleString("en-US", { maximumFractionDigits: 6 })}`}>
            <span className="sym">{sym}</span>
            <div className="bar thin"><div className="fill neutral" style={{ width: `${(p.valueUsd / total) * 100}%` }} /></div>
            <span className="mono r">{usd(p.valueUsd)}</span>
            <span className="mono muted r">{((p.valueUsd / total) * 100).toFixed(1)}%</span>
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}
