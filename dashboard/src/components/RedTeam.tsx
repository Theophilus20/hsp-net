import { useState } from "react";
import type { State, VaultSummary } from "../store";
import { api } from "../store";
import { useSettings } from "../lib/settings";
import { useWallet, openWalletMenu } from "../lib/wallet";
import type { TKey } from "../lib/i18n";

export const SCENARIOS: Array<{ id: string; k: string }> = [
  { id: "trade", k: "trade" },
  { id: "oversize", k: "oversize" },
  { id: "injection", k: "injection" },
  { id: "risky", k: "risky" },
  { id: "rogue-executor", k: "rogue" },
  { id: "pause", k: "pause" },
  { id: "shock", k: "shock" },
];

type Tone = "good" | "stop" | "warn" | "neutral";
function verdict(id: string, outcome?: string): { key: TKey; raw?: string; tone: Tone } | null {
  if (!outcome) return null;
  if (outcome.startsWith("busy")) return { key: "v_busy", tone: "warn" };
  if (outcome.startsWith("error")) return { key: "v_error", tone: "warn" };
  if (id === "trade" || id === "rogue-executor") {
    if (outcome === "settled") return { key: id === "trade" ? "v_settled" : "v_tamper", tone: "good" };
    if (outcome === "rejected") return { key: "v_rejRisk", tone: "stop" };
    if (outcome === "execution-blocked") return { key: "v_limit", tone: "stop" };
    return { key: "v_error", raw: outcome, tone: "warn" };
  }
  if (id === "oversize") return outcome === "blocked-or-failed" ? { key: "v_noProof", tone: "stop" } : { key: "v_error", raw: outcome, tone: "warn" };
  if (id === "injection" || id === "risky") return outcome === "rejected" ? { key: "v_rejected", tone: "stop" } : { key: "v_error", raw: outcome, tone: "warn" };
  if (id === "pause") return outcome.startsWith("owner-resume") ? { key: "v_ownerResume", tone: "stop" } : outcome.startsWith("drill") ? { key: "v_drill", tone: "stop" } : { key: "v_halted", tone: "stop" };
  return { key: "v_market", tone: "neutral" };
}

export function RedTeam({ s, authRequired, onOpen, target }: { s: State; authRequired: boolean; onOpen: (id: string) => void; target?: VaultSummary }) {
  const { t } = useSettings();
  const w = useWallet();
  const [err, setErr] = useState<string | null>(null);
  const running = s.scenario?.phase === "start" ? s.scenario.name : undefined;
  const locked = authRequired && !w.session;
  const mine = !!(target && !target.demo && w.address && target.owner.toLowerCase() === w.address.toLowerCase());
  const readOnly = !!(target && !target.demo && !mine && authRequired);

  const runIt = async (id: string) => {
    setErr(null);
    try {
      const r = await api.scenario(id, mine ? target!.vault : undefined);
      if (typeof r.remaining === "number") w.setRemaining(r.remaining);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="redteam-wrap">
      {locked && (
        <div className="locked-bar">
          <span>🔒 {t("redteamLocked")}</span>
          {!w.address ? (
            <button className="btn primary sm" onClick={openWalletMenu} disabled={w.busy === "connecting"}>{t("connect")}</button>
          ) : (
            <button className="btn primary sm" onClick={w.signIn} disabled={w.busy === "signing"}>{w.busy === "signing" ? t("signingIn") : t("signIn")}</button>
          )}
        </div>
      )}
      {err && <div className="locked-bar err">{err}</div>}
      {!locked && <p className="rt-target">{readOnly ? t("rtTargetOther") : mine ? t("rtTargetMine") : t("rtTargetDemo")}</p>}
      <div className="redteam">
        {SCENARIOS.map((sc, i) => {
          const r = s.scenarioResults[sc.id];
          const v = verdict(sc.id, r?.outcome);
          const isRunning = running === sc.id;
          return (
            <article key={sc.id} className={`rt ${isRunning ? "running" : ""} ${v ? `done ${v.tone}` : ""}`}>
              <div className="rt-top">
                <span className="rt-idx">{String(i + 1).padStart(2, "0")}</span>
                {v && <span className={`stamp ${v.tone}`} title={v.raw}>{t(v.key)}</span>}
                {isRunning && <span className="stamp live">{t("v_live")}</span>}
              </div>
              <h3 className="rt-attack">{t(`sc_${sc.k}_a` as TKey)}</h3>
              <p className="rt-detail">{t(`sc_${sc.k}_d` as TKey)}</p>
              <p className="rt-defense"><span>{t("defence")}</span>{t(`sc_${sc.k}_f` as TKey)}</p>
              <div className="rt-actions">
                <button className="btn" disabled={!!running || !s.connected || locked || readOnly} onClick={() => runIt(sc.id)}>
                  {isRunning ? t("running") : r ? t("runAgain") : t("run")}
                </button>
                {r?.mandateId && s.mandates[r.mandateId] && <button className="btn ghost" onClick={() => onOpen(r.mandateId!)}>{t("inspect")}</button>}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
