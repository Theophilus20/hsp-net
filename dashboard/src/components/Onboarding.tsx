import { useSettings } from "../lib/settings";
import { useWallet, openWalletMenu } from "../lib/wallet";
import { short } from "../store";
import { HowItWorks } from "./HowItWorks";
import { Logo3D } from "./Logo";

/**
 * What a new visitor sees: no vault data from anyone — just the path to their own vault.
 *   left: pitch + next action · right: "get started" card with the 4 steps · below: how it works
 */
export function Onboarding({ hasVault, onCreate, onDemo }: { hasVault: boolean; onCreate: () => void; onDemo?: () => void }) {
  const { t } = useSettings();
  const w = useWallet();
  const step = !w.address ? 1 : hasVault ? 3 : 2;
  const steps: Array<[string, string]> = [
    [t("obStep1"), t("obStep1d")],
    [t("obStep2"), t("obStep2d")],
    [t("obStep3"), t("obStep3d")],
    [t("obStep4"), t("obStep4d")],
  ];
  return (
    <main className="onboard">
      <section className="ob-hero" data-tour="ob-hero">
        <span className="eyebrow">HashKey Chain · HSP</span>
        <h1>{t("obTitle")}</h1>
        <p>{t("obSub")}</p>
        <div className="ob-cta" data-tour="ob-cta">
          {!w.address ? (
            <button className="btn primary lg" onClick={openWalletMenu}>{t("connect")}</button>
          ) : hasVault ? (
            <span className="muted">{t("obLoading")}</span>
          ) : (
            <button className="btn primary lg" onClick={onCreate}>+ {t("createVault")}</button>
          )}
          {onDemo && <button className="btn ghost lg ob-demo" onClick={onDemo} data-tour="ob-demo">{t("obDemo")} →</button>}
        </div>
        {w.address && <span className="muted mono ob-who">{t("obConnected", { a: short(w.address, 4) })}</span>}
        <ul className="ob-trust">
          <li><span>◆</span>{t("obTrust1")}</li>
          <li><span>◆</span>{t("obTrust2")}</li>
          <li><span>◆</span>{t("obTrust3")}</li>
        </ul>
      </section>

      <aside className="ob-card">
        <div className="ob-card-head">
          <Logo3D size={64} />
          <div>
            <span className="eyebrow">{t("obGetStarted")}</span>
            <strong>{t("obStepOf", { i: Math.min(step, 4), n: 4 })}</strong>
          </div>
        </div>
        <ol className="ob-steps" data-tour="ob-steps">
          {steps.map(([h, d], i) => (
            <li key={h} className={i + 1 < step ? "done" : i + 1 === step ? "now" : ""}>
              <span className="ob-n">{i + 1 < step ? "✓" : i + 1}</span>
              <div><strong>{h}</strong><span>{d}</span></div>
            </li>
          ))}
        </ol>
      </aside>

      <section className="panel ob-how">
        <div className="panel-head"><h2>{t("howTitle")}</h2><span>{t("howSub")}</span></div>
        <HowItWorks />
      </section>
    </main>
  );
}
