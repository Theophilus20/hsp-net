import type { Payment, State } from "../store";
import { useSettings } from "../lib/settings";
import { ago, short, usd } from "../store";
import { AGENT_COLOR } from "../lib/colors";
import { roleLabel } from "../lib/i18n";

const ROLES = [
  { id: "signal", name: "roleSignal" },
  { id: "risk", name: "roleRisk" },
  { id: "execution", name: "roleExecution" },
  { id: "settlement", name: "roleSettlement" },
  { id: "treasury", name: "roleTreasury" },
] as const;

export function Economy({ s, explorer }: { s: State; explorer?: string }) {
  const { t } = useSettings();
  const volume = s.payments.reduce((a, p) => a + Number(p.usd), 0);
  return (
    <div className="econ">
      <div className="econ-sum">
        <div><b className="mono">{s.payments.length}</b><span>{t("econPayments")}</span></div>
        <div><b className="mono">{usd(volume, 2)}</b><span>{t("econVolume")}</span></div>
        <div><b className="mono">{s.payments.length}</b><span>{t("econPayees")}</span></div>
      </div>
      <table>
        <thead><tr><th>{t("agent")}</th><th className="r">{t("earned")}</th><th className="r">{t("paid")}</th><th className="r">{t("net")}</th></tr></thead>
        <tbody>
          {ROLES.map((r) => {
            const e = s.economy[r.id] ?? { earnedUsd: 0, paidUsd: 0, stealthAddresses: 0 };
            const net = e.earnedUsd - e.paidUsd;
            return (
              <tr key={r.id}>
                <td><span className="swatch" style={{ background: AGENT_COLOR[r.id] }} />{t(r.name)}</td>
                <td className="r mono">{usd(e.earnedUsd, 2)}</td>
                <td className="r mono muted">{usd(e.paidUsd, 2)}</td>
                <td className={`r mono ${net > 0 ? "pos" : net < 0 ? "neg" : ""}`}>{usd(net, 2)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="feed-title">{t("stream")}</div>
      <Stream payments={s.payments} explorer={explorer} />
    </div>
  );
}

function Stream({ payments, explorer }: { payments: Payment[]; explorer?: string }) {
  const { t } = useSettings();
  if (!payments.length) return <div className="empty small">{t("noPayments")}</div>;
  return (
    <ul className="stream">
      {payments.slice(0, 9).map((p) => (
        <li key={p.flowId}>
          <span className="swatch" style={{ background: AGENT_COLOR[p.from] }} />
          <span className="who">{roleLabel(t, p.from)} <span className="muted">→</span> {roleLabel(t, p.to)}</span>
          <b className="mono">${p.usd}</b>
          {explorer && p.txHash ? (
            <a className="mono addr" href={`${explorer}/address/${p.payTo}`} target="_blank" rel="noreferrer" title="one-time stealth address">{short(p.payTo, 4)}</a>
          ) : (
            <span className="mono addr" title="one-time stealth address">{short(p.payTo, 4)}</span>
          )}
          <span className="muted mono">{ago(p.ts)}</span>
        </li>
      ))}
    </ul>
  );
}
