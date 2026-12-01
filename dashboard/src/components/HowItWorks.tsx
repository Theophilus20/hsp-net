import { useSettings } from "../lib/settings";
import type { TKey } from "../lib/i18n";

/** Voxel-style step glyphs (same visual language as the society scene and the mark). */
const ICONS: Record<number, JSX.Element> = {
  1: ( // seal: a cube with a lock slit
    <svg viewBox="0 0 48 48" aria-hidden><path d="M24 6 40 15v18L24 42 8 33V15z" className="ic-face" /><path d="M24 6 40 15 24 24 8 15z" className="ic-top" /><path d="M24 24v18" className="ic-line" /><rect x="21" y="27" width="6" height="7" rx="1.2" className="ic-accent" /><path d="M22.2 27v-2a1.8 1.8 0 0 1 3.6 0v2" className="ic-line-accent" /></svg>
  ),
  2: ( // proof: hidden box + check
    <svg viewBox="0 0 48 48" aria-hidden><rect x="7" y="9" width="24" height="24" rx="3" className="ic-face dashed" /><path d="M12 16h14M12 21h10M12 26h12" className="ic-line faint" /><circle cx="33" cy="32" r="9" className="ic-accent" /><path d="m29 32 3 3 5-6" className="ic-check" /></svg>
  ),
  3: ( // pay: coin travelling to a one-time address
    <svg viewBox="0 0 48 48" aria-hidden><circle cx="13" cy="24" r="7" className="ic-accent" /><path d="M13 20v8M10.5 22h4a1.5 1.5 0 0 1 0 3h-3a1.5 1.5 0 0 0 0 3h4" className="ic-line-on-accent" /><path d="M22 24h10" className="ic-line dashed" /><path d="m30 20 4 4-4 4" className="ic-line" /><rect x="36" y="17" width="8" height="14" rx="2" className="ic-face" /><path d="M38.5 21h3M38.5 24h3M38.5 27h2" className="ic-line faint" /></svg>
  ),
  4: ( // approve: signature stamp
    <svg viewBox="0 0 48 48" aria-hidden><rect x="8" y="8" width="26" height="32" rx="3" className="ic-face" /><path d="M13 15h16M13 20h12" className="ic-line faint" /><path d="M13 31c3-5 5 4 8-1s4 2 7-2" className="ic-line" /><circle cx="36" cy="34" r="7" className="ic-accent" /><path d="m33 34 2 2 4-4" className="ic-check" /></svg>
  ),
  5: ( // execute + settle: chained blocks
    <svg viewBox="0 0 48 48" aria-hidden><rect x="5" y="19" width="10" height="10" rx="2" className="ic-face" /><rect x="19" y="19" width="10" height="10" rx="2" className="ic-face" /><rect x="33" y="19" width="10" height="10" rx="2" className="ic-accent" /><path d="M15 24h4M29 24h4" className="ic-line" /><path d="M38 9v6M35 12h6" className="ic-line" /></svg>
  ),
};

const COLORS = ["var(--series-1)", "var(--series-1)", "var(--series-2)", "var(--series-2)", "var(--series-3)"];

export function HowItWorks({ onTry }: { onTry?: () => void }) {
  const { t } = useSettings();
  return (
    <div className="how">
      <ol className="how-steps">
        {[1, 2, 3, 4, 5].map((n) => (
          <li key={n} className="how-step" style={{ ["--accent" as string]: COLORS[n - 1] }}>
            <div className="how-icon">{ICONS[n]}</div>
            <div className="how-num">0{n}</div>
            <h3>{t(`how${n}t` as TKey)}</h3>
            <p>{t(`how${n}d` as TKey)}</p>
          </li>
        ))}
      </ol>
      {onTry && <div className="how-try">
        <div className="how-try-steps">
          <span><b>1</b> {t("try1")}</span>
          <span className="sep" aria-hidden>→</span>
          <span><b>2</b> {t("try2")}</span>
          <span className="sep" aria-hidden>→</span>
          <span><b>3</b> {t("try3")}</span>
        </div>
        <button className="btn primary" onClick={onTry}>{t("redteam")} ↓</button>
      </div>}
    </div>
  );
}
