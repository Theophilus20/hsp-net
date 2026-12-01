import { short, type VaultSummary } from "../store";
import { useSettings } from "../lib/settings";
import { roleLabel, type TKey } from "../lib/i18n";

const LABELS: Record<string, string | { k: TKey }> = {
  governor: "RiskGovernor", vault: "AgentVault", registry: "AgentRegistry", verifier: { k: "depVerifier" },
  announcer: { k: "depAnnouncer" }, router: { k: "depRouter" }, poseidonT3: "Poseidon(2)", poseidonT6: "Poseidon(5)",
  factory: "VaultFactory", governorDeployer: "GovernorDeployer", vaultDeployer: "VaultDeployer",
};
const PER_VAULT = ["vault", "governor", "registry"];

export function Deployment({ meta, explorer, target }: { meta: any; explorer?: string; target?: VaultSummary }) {
  const { t } = useSettings();
  const lbl = (k: string) => { const v = LABELS[k]; return !v ? k : typeof v === "string" ? v : t(v.k); };
  const dep = meta?.deployment;
  if (!dep) return <div className="empty small">…</div>;
  const link = (a: string) => explorer ? <a className="mono" href={`${explorer}/address/${a}`} target="_blank" rel="noreferrer">{short(a, 6)}</a> : <span className="mono">{short(a, 6)}</span>;
  return (
    <div className="deploy">
      <span className="eyebrow">{t("thisVault")}{target && !target.demo ? ` · ${t("owner")} ${short(target.owner, 4)}` : ""}</span>
      <div className="deploy-grid">
        {PER_VAULT.map((k) => {
          const a = target ? (target as unknown as Record<string, string>)[k] : (dep.contracts as Record<string, string>)[k];
          return a ? <div key={k}><span>{lbl(k)}</span>{link(a)}</div> : null;
        })}
        {Object.entries((target?.agents ?? meta.agents ?? {}) as Record<string, { address: string }>).filter(([r]) => ["signal", "risk", "execution", "settlement", "auditor", "guardian"].includes(r)).map(([r, a]) => (
          <div key={r}><span className="cap">{t("depAgent", { role: roleLabel(t, r) })}</span>{link(a.address)}</div>
        ))}
      </div>
      <span className="eyebrow">{t("sharedInfra")}</span>
      <div className="deploy-grid">
        {Object.entries(dep.contracts as Record<string, string>).filter(([k]) => !PER_VAULT.includes(k)).map(([k, a]) => (
          <div key={k}><span>{lbl(k)}</span>{link(a)}</div>
        ))}
      </div>
      <div className="policy-tree">
        <span className="eyebrow">{t("depPolicyTree")}</span>
        <span className="muted">root {short("0x" + BigInt(dep.policyRoot).toString(16), 8)} · {t("depPolicyNote")}</span>
        <div className="caps">
          {(meta.policyEntries ?? []).map((e: any) => <span key={e.token} className="cap-chip">{e.symbol}</span>)}
        </div>
      </div>
    </div>
  );
}
