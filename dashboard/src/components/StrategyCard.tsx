import { useEffect, useState } from "react";
import { useSettings } from "../lib/settings";
import type { TKey } from "../lib/i18n";
import { api, num, usd, type Strategy, type VaultSummary } from "../store";

const RISK_PCT = { 1: 0.5, 2: 1, 3: 1.5, 4: 2.5, 5: 4 } as const;

/** Owner's trading rules (risk appetite → position size, stop-loss, take-profit) + open positions with their stops. */
export function StrategyCard({ target, canEdit, onSaved }: { target: VaultSummary; canEdit: boolean; onSaved: () => void }) {
  const { t } = useSettings();
  const capOf = (v: VaultSummary) => (v.state?.policy?.maxPositionBps ?? 10_000) / 100;
  const clamp = (s: Strategy, v: VaultSummary) => ({ ...s, maxPositionPct: Math.min(s.maxPositionPct, capOf(v)) });
  const [draft, setDraft] = useState<Strategy>(() => clamp(target.strategy, target));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const capPct = (target.state?.policy?.maxPositionBps ?? 10_000) / 100;
  useEffect(() => setDraft(clamp(target.strategy, target)), [target.vault, target.state?.policy?.maxPositionBps]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.strategy(target.vault, draft);
      setDraft(r.strategy);
      setMsg({ ok: true, text: t("rulesSaved") });
      onSaved();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const changed = JSON.stringify({ ...draft, custom: undefined }) !== JSON.stringify({ ...clamp(target.strategy, target), custom: undefined });
  const num_ = (k: keyof Strategy, label: string, max: number, step = 0.5) => (
    <label className="op-field">
      <span>{label}</span>
      <input type="number" inputMode="decimal" min={1} max={max} step={step} disabled={!canEdit} value={draft[k] as number}
        onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })} />
    </label>
  );

  return (
    <div className="strategy">
      <section className="op-card span2" data-tour="rules">
        <h3>{t("strategy")}</h3>
        <div className="appetite">
          <span className="set-label">{t("appetite")}: <strong>{t(`app${draft.appetite}` as TKey)}</strong></span>
          <input type="range" min={1} max={5} step={1} disabled={!canEdit} value={draft.appetite}
            onChange={(e) => setDraft({ ...draft, appetite: Number(e.target.value) as Strategy["appetite"] })} aria-label={t("appetite")} />
          <div className="ticks">{[1, 2, 3, 4, 5].map((n) => <span key={n}>{t(`app${n}` as TKey)}</span>)}</div>
          <p className="pop-note">{t("appetiteHint", { r: RISK_PCT[draft.appetite] })}</p>
        </div>
        <div className="op-fields">
          {num_("stopLossPct", t("stopLoss"), 50)}
          {num_("takeProfitPct", t("takeProfit"), 300)}
          {num_("maxPositionPct", `${t("maxPosition")} (≤ ${capPct})`, capPct)}
        </div>
        {canEdit && (
          <div className="op-actions">
            <button className="btn primary" disabled={busy || !changed} onClick={save}>{busy ? "…" : t("saveRules")}</button>
          </div>
        )}
        {msg && <p className={`pop-note ${msg.ok ? "" : "err"}`}>{msg.text}</p>}
        <p className="pop-note subtle">{t("rulesNote")}</p>
      </section>

      <section className="op-card span2">
        <h3>{t("positionsT")}</h3>
        {target.positions.length === 0 ? (
          <p className="muted small">{t("noPositions")}</p>
        ) : (
          <div className="pos-table" role="table">
            <div className="pos-row head" role="row">
              <span /> <span>{t("colEntry")}</span><span>{t("colPrice")}</span><span>{t("colPnl")}</span><span>{t("colStop")}</span><span>{t("colTarget")}</span>
            </div>
            {target.positions.map((p) => (
              <div className="pos-row" role="row" key={p.symbol}>
                <span className="pos-sym"><strong>{p.symbol}</strong><span className="muted mono">{num(p.amount, 4)} · {usd(p.valueUsd)}</span></span>
                <span className="mono">{p.entry ? `$${p.entry.toPrecision(5)}` : "—"}</span>
                <span className="mono">${p.price.toPrecision(5)}</span>
                <span className={`mono ${p.pnlPct === null ? "" : p.pnlPct >= 0 ? "good" : "bad"}`}>{p.pnlPct === null ? "—" : `${p.pnlPct >= 0 ? "+" : ""}${p.pnlPct.toFixed(2)}%`}</span>
                <span className="mono">{p.stop ? `$${p.stop.toPrecision(5)}` : "—"}</span>
                <span className="mono">{p.target ? `$${p.target.toPrecision(5)}` : "—"}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
