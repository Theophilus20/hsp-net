import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useSettings } from "../lib/settings";
import type { TKey } from "../lib/i18n";

export interface TourStep { target: string; title: TKey; body: TKey }

const DONE_KEY = (id: string) => `hspnet.tour.${id}.v1`;
export const tourDone = (id: string) => localStorage.getItem(DONE_KEY(id)) === "1";
export const resetTours = () => Object.keys(localStorage).filter((k) => k.startsWith("hspnet.tour.")).forEach((k) => localStorage.removeItem(k));
/** Settings → "Take the tour" */
export const startTour = () => {
  resetTours();
  window.dispatchEvent(new Event("hspnet:tour"));
};

const el = (target: string) => document.querySelector<HTMLElement>(`[data-tour="${target}"]`);

/**
 * Product tour: spotlights one element at a time with an arrowed card.
 * Back / Next / Skip, ← → Esc on the keyboard; steps whose element is not on screen are skipped.
 */
export function Tour({ id, steps, auto = true }: { id: string; steps: TourStep[]; auto?: boolean }) {
  const { t } = useSettings();
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  // only steps whose element is actually visible right now (e.g. desktop vs mobile layouts)
  const live = steps.filter((s) => { const e = el(s.target); return !!e && e.getClientRects().length > 0; });
  const step = live[Math.min(i, live.length - 1)];

  // first visit: open after the page has painted; "Take the tour" re-opens it
  useEffect(() => {
    const go = () => { setI(0); setOpen(true); };
    const timer = auto && !tourDone(id) ? setTimeout(go, 900) : undefined;
    window.addEventListener("hspnet:tour", go);
    return () => { if (timer) clearTimeout(timer); window.removeEventListener("hspnet:tour", go); };
  }, [id, auto]);

  const finish = useCallback(() => {
    localStorage.setItem(DONE_KEY(id), "1");
    setOpen(false);
  }, [id]);

  const measure = useCallback(() => {
    const e = step && el(step.target);
    setRect(e ? e.getBoundingClientRect() : null);
  }, [step]);

  useLayoutEffect(() => {
    if (!open || !step) return;
    const e = el(step.target);
    e?.scrollIntoView({ block: "center", behavior: "smooth" });
    const t1 = setTimeout(measure, 380);
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => { clearTimeout(t1); window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
  }, [open, step, measure]);

  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => {
      if (e.key === "Escape") finish();
      if (e.key === "ArrowRight") setI((x) => (x + 1 >= live.length ? (finish(), x) : x + 1));
      if (e.key === "ArrowLeft") setI((x) => Math.max(0, x - 1));
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [open, live.length, finish]);

  if (!open || !step || !rect) return null;

  const pad = 8;
  const vw = window.innerWidth, vh = window.innerHeight;
  const cardW = Math.min(340, vw - 24);
  const below = rect.bottom + 180 < vh || rect.top < 200;
  const top = below ? Math.min(rect.bottom + pad + 14, vh - 190) : Math.max(12, rect.top - pad - 14 - 170);
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - cardW / 2, vw - cardW - 12));
  const arrowLeft = Math.max(16, Math.min(rect.left + rect.width / 2 - left, cardW - 16));
  const last = i >= live.length - 1;

  return (
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      <div className="tour-hole" style={{ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }} />
      <div className={`tour-card ${below ? "below" : "above"}`} style={{ top, left, width: cardW }}>
        <span className="tour-arrow" style={{ left: arrowLeft }} />
        <div className="tour-head">
          <span className="eyebrow">{t("tourStep", { i: i + 1, n: live.length })}</span>
          <button className="btn ghost sm" onClick={finish}>{t("tourSkip")}</button>
        </div>
        <h4 id="tour-title">{t(step.title)}</h4>
        <p>{t(step.body)}</p>
        <div className="tour-foot">
          <div className="tour-dots">{live.map((_, k) => <span key={k} className={k === i ? "on" : ""} />)}</div>
          <div className="tour-nav">
            {i > 0 && <button className="btn ghost sm" onClick={() => setI(i - 1)}>{t("tourBack")}</button>}
            <button className="btn primary sm" onClick={() => (last ? finish() : setI(i + 1))} autoFocus>{last ? t("tourDone") : t("tourNext")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

export const START_TOUR: TourStep[] = [
  { target: "ob-hero", title: "tWelcomeT", body: "tWelcomeB" },
  { target: "wallet", title: "tWalletT", body: "tWalletB" },
  { target: "ob-steps", title: "tStepsT", body: "tStepsB" },
  { target: "ob-cta", title: "tCtaT", body: "tCtaB" },
  { target: "ob-demo", title: "tDemoT", body: "tDemoB" },
  { target: "settings", title: "tSettingsT", body: "tSettingsB" },
];

export const DASH_TOUR: TourStep[] = [
  { target: "vaultbar", title: "tVaultsT", body: "tVaultsB" },
  { target: "kpis", title: "tKpisT", body: "tKpisB" },
  { target: "society", title: "tSocietyT", body: "tSocietyB" },
  { target: "my-vault", title: "tMyVaultT", body: "tMyVaultB" },
  { target: "rules", title: "tRulesT", body: "tRulesB" },
  { target: "redteam", title: "tRedT", body: "tRedB" },
  { target: "ledger", title: "tLedgerT", body: "tLedgerB" },
  { target: "lens", title: "tLensT", body: "tLensB" },
  { target: "lens-m", title: "tLensT", body: "tLensB" },
  { target: "journal", title: "tJournalT", body: "tJournalB" },
];
