import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSociety, api, explorerFor, usd, type Lens, type TokenInfo, type ApprovalReq, type RawEvent, type VaultSummary } from "./store";
import { useSettings } from "./lib/settings";
import { WalletProvider, useWallet, openWalletMenu } from "./lib/wallet";
import { auditMandate } from "./lib/audit";
import { TopBar, LensSwitch } from "./components/TopBar";
import { Society3D } from "./components/Society3D";
import { HowItWorks } from "./components/HowItWorks";
import { RedTeam } from "./components/RedTeam";
import { OperatorPanel } from "./components/OperatorPanel";
import { Ledger, describeIntent, type IntentView } from "./components/Ledger";
import { Drawer } from "./components/Drawer";
import { RiskPanel } from "./components/RiskPanel";
import { Economy } from "./components/Economy";
import { Chain } from "./components/Chain";
import { Console } from "./components/Console";
import { Deployment } from "./components/Deployment";
import { LogoFlat } from "./components/Logo";
import { VaultBar, CreateVault, vaultName } from "./components/Vaults";
import { Onboarding } from "./components/Onboarding";
import { StrategyCard } from "./components/StrategyCard";
import { Tour, START_TOUR, DASH_TOUR } from "./components/Tour";
import { DocsPage } from "./components/DocsPage";

const NET_LABEL: Record<number, string> = { 133: "HashKey Testnet 133", 177: "HashKey Chain 177", 31337: "Local devnet" };

export default function App() {
  const soc = useSociety();
  return (
    <WalletProvider chainId={soc.state.meta?.chainId}>
      <Shell {...soc} />
    </WalletProvider>
  );
}

function useHashRoute() {
  const [h, setH] = useState(() => location.hash);
  useEffect(() => {
    const on = () => setH(location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return h;
}

function Shell({ state: s, dispatch, onEvent, refresh, select, setViewer }: ReturnType<typeof useSociety>) {
  const { t, viewKey } = useSettings();
  const route = useHashRoute();
  const onDocs = route.startsWith("#/docs");
  const w = useWallet();
  const [lens, setLens] = useState<Lens>("public");
  const [sel, setSel] = useState<string>();
  const [intents, setIntents] = useState<Record<string, IntentView | null>>({});
  const redRef = useRef<HTMLElement>(null);
  const meta = s.meta;
  const chainId: number | undefined = meta?.chainId;
  const explorer = explorerFor(chainId);
  const tokens = meta?.deployment?.tokens as Record<string, TokenInfo> | undefined;
  const mandates = useMemo(() => Object.values(s.mandates).sort((a, b) => b.createdAt - a.createdAt), [s.mandates]);
  const settled = mandates.filter((m) => m.stage === "settled").length;
  const stopped = mandates.filter((m) => ["rejected", "blocked", "failed"].includes(m.stage)).length;
  const zkAvg = s.zk.samples.length ? s.zk.samples.reduce((a, b) => a + b, 0) / s.zk.samples.length : meta?.stats?.zk?.avgMs ?? 0;
  const volume = s.payments.reduce((a, p) => a + Number(p.usd), 0);
  const m = sel ? s.mandates[sel] : undefined;
  const authRequired = !!meta?.auth?.required;
  const isOperator = !authRequired && !!meta; // local devnet: host controls (payment approvals)
  const vaults = (meta?.vaults ?? []) as VaultSummary[];
  const target = vaults.find((v) => v.vault.toLowerCase() === s.vault?.toLowerCase());
  const isMine = !!(target && !target.demo && w.address && target.owner.toLowerCase() === w.address.toLowerCase());
  const [creating, setCreating] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  const myVaults = vaults.filter((v) => !v.demo && !!w.address && v.owner.toLowerCase() === w.address.toLowerCase());
  const demoVault = vaults.find((v) => v.demo);

  // the server sends only the demo vault + the connected wallet's own vaults
  useEffect(() => setViewer(w.address), [w.address, setViewer]);
  // disconnecting returns to the blank start screen
  useEffect(() => {
    if (!w.address) setDemoOpen(false);
  }, [w.address]);
  /** dashboard data is shown only for your own vault, or for the public demo when you explicitly open it */
  const showDash = onDocs || (isMine && !!target) || (demoOpen && !!target?.demo);
  const openDemo = demoVault ? () => { setDemoOpen(true); void select(demoVault.vault); } : undefined;
  const pick = (v: string) => {
    if (demoVault && v === demoVault.vault) setDemoOpen(true);
    void select(v);
  };

  // signing in with a wallet that owns vaults jumps to the first one (once per wallet)
  const jumped = useRef<string | null>(null);
  useEffect(() => {
    if (!w.address || jumped.current === w.address || !vaults.length) return;
    // the first state response can predate the wallet (demo vault only) — wait until our vault is in it
    const first = vaults.find((v) => !v.demo && v.owner.toLowerCase() === w.address!.toLowerCase());
    if (!first) return;
    jumped.current = w.address;
    if (first.vault !== s.vault) void select(first.vault);
  }, [w.address, vaults, s.vault, select]);

  // 3D scene + other listeners only see events of the vault on screen
  const vaultRef = useRef(s.vault);
  vaultRef.current = s.vault;
  const onVaultEvent = useCallback((fn: (e: RawEvent) => void) => onEvent((e) => {
    const v = e.data?.vault as string | undefined;
    if (!v || v.toLowerCase() === vaultRef.current?.toLowerCase()) fn(e);
  }), [onEvent]);

  // auditor lens: open sealed intents in-browser
  useEffect(() => setIntents({}), [viewKey]);
  const wantIntent = useCallback((id: string) => {
    if (!viewKey) return;
    setIntents((cur) => (id in cur ? cur : { ...cur, [id]: null }));
    auditMandate(id, viewKey).then((a) => {
      const it = a.intent?.plaintext ?? a.decisionLog?.plaintext?.intent;
      setIntents((cur) => ({ ...cur, [id]: describeIntent(it, tokens) ?? null }));
    });
  }, [viewKey, tokens]);

  return (
    <div className={`app lens-${lens}`} id="top">
      <TopBar lens={lens} setLens={setLens} chainId={chainId} connected={s.connected} meta={meta} onDocs={onDocs} />
      <NetworkBanner />
      {onDocs ? <DocsPage route={route} /> : !showDash ? (
        <Onboarding hasVault={myVaults.length > 0} onCreate={() => setCreating(true)} onDemo={openDemo} />
      ) : <>
      <div className="mobile-lens"><LensSwitch lens={lens} setLens={setLens} compact /></div>
      <VaultBar vaults={vaults} selected={s.vault} onSelect={pick} onCreate={() => setCreating(true)} />

      <section className="kpis" aria-label="key metrics" data-tour="kpis">
        <Kpi label={t("kpiNav")} value={s.risk ? usd(s.risk.nav) : "—"} sub={s.risk ? t("kpiNavSub", { dd: (s.risk.drawdownBps / 100).toFixed(2) }) : ""} />
        <Kpi label={t("kpiMandates")} value={String(mandates.length)} sub={t("kpiMandatesSub", { s: settled, x: stopped })} />
        <Kpi label={t("kpiProofs")} value={String(s.zk.ok || meta?.stats?.zk?.proofs || 0)} sub={t("kpiProofsSub", { ms: (zkAvg / 1000).toFixed(2), b: s.zk.blocked })} />
        <Kpi label={t("kpiPayments")} value={usd(volume, 2)} sub={t("kpiPaymentsSub", { n: s.payments.length })} />
        <Kpi label={t("kpiJournal")} value={String(s.journal.length ? s.journal[s.journal.length - 1].index + 1 : 0)} sub={t("kpiJournalSub")} mono />
      </section>

      <main className="layout">
        <section className="panel society-panel" data-tour="society">
          <PanelHead title={t("society")} sub={t("societySub")} />
          <Society3D s={s} onEvent={onVaultEvent} network={`${chainId ? NET_LABEL[chainId] ?? `chain ${chainId}` : ""}${target ? ` · ${vaultName(t, target, w.address)}` : ""}`} />
          <div className="society-legend">
            <span><i className="lg pay" /> HSP · x402 · EIP-3009</span>
            <span><i className="lg call" /> {t("legendCall")}</span>
            <span className="muted hide-sm">{t("legendDrag")}</span>
          </div>
        </section>

        <section className="panel risk-panel">
          <PanelHead title={t("risk")} sub={t("riskSub")} />
          <RiskPanel r={s.risk} series={s.navSeries} />
        </section>

        <section className="panel how-panel">
          <PanelHead title={t("howTitle")} sub={t("howSub")} />
          <HowItWorks onTry={() => redRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })} />
        </section>

        <section className="panel redteam-panel" ref={redRef} id="redteam" data-tour="redteam">
          <PanelHead title={t("redteam")} sub={t("redteamSub")} />
          <RedTeam s={s} authRequired={authRequired} onOpen={setSel} target={target} />
        </section>

        {target && isMine && (
          <section className="panel operator-panel" id="my-vault" data-tour="my-vault">
            <PanelHead title={`${t("vaultPanel")} · ${vaultName(t, target, w.address)}`} sub={t("vaultPanelSub")} />
            <OperatorPanel meta={meta} target={target} risk={s.risk} explorer={explorer} chainId={chainId} onChanged={refresh} />
            <StrategyCard target={target} canEdit={!!w.session || !authRequired} onSaved={refresh} />
          </section>
        )}
        {target?.demo && (
          <section className="panel operator-panel">
            <StrategyCard target={target} canEdit={false} onSaved={refresh} />
          </section>
        )}
        {!isMine && w.address && !vaults.some((v) => !v.demo && v.owner.toLowerCase() === w.address!.toLowerCase()) && (
          <section className="panel operator-panel">
            <div className="locked-bar">
              <span>{t("noVaultYet")} {t("createSub")}</span>
              <button className="btn primary sm" onClick={() => setCreating(true)}>+ {t("createVault")}</button>
            </div>
          </section>
        )}
        {!w.address && (
          <section className="panel operator-panel">
            <div className="locked-bar">
              <span>{t("connectToCreate")}</span>
              <button className="btn primary sm" onClick={openWalletMenu}>{t("connect")}</button>
            </div>
          </section>
        )}

        <section className="panel ledger-panel" data-tour="ledger">
          <PanelHead title={t("mandates")} sub={lens === "public" ? t("mandatesSubPublic") : viewKey ? t("mandatesSubAuditor") : t("auditorKeyNeeded")} />
          <Ledger mandates={mandates} lens={lens} intents={intents} wantIntent={wantIntent} tokens={tokens} onOpen={setSel} selected={sel} />
        </section>

        <section className="panel econ-panel">
          <PanelHead title={t("economy")} sub={t("economySub")} />
          <Economy s={s} explorer={explorer} />
        </section>

        <section className="panel chain-panel" data-tour="journal">
          <PanelHead title={t("journal")} sub={t("journalSub")} />
          <Chain entries={s.journal} explorer={explorer} />
        </section>

        <section className="panel console-panel">
          <PanelHead title={t("console")} />
          <Console logs={s.logs} />
        </section>

        <section className="panel deploy-panel">
          <PanelHead title={t("deployment")} sub={chainId ? NET_LABEL[chainId] : ""} />
          <Deployment meta={meta} explorer={explorer} target={target} />
        </section>
      </main>

      </>}
      <footer className="foot">
        <LogoFlat size={18} />
        <span className="muted">Groth16 · Poseidon · X25519 · ERC-5564 · EIP-712 · EIP-3009 · x402</span>
      </footer>

      {!onDocs && (showDash ? <Tour key="dash" id="dashboard" steps={DASH_TOUR} /> : <Tour key="start" id="start" steps={START_TOUR} />)}
      {creating && <CreateVault chainId={chainId} refresh={refresh} onClose={() => setCreating(false)} onCreated={(v) => { void select(v); setTimeout(() => setCreating(false), 2200); }} />}
      {m && <Drawer m={m} lens={lens} setLens={setLens} payments={s.payments} explorer={explorer} tokens={tokens} onClose={() => setSel(undefined)} />}
      <Approvals reqs={s.approvals} canApprove={isOperator} onDone={(id) => dispatch({ type: "approvalDone", id })} />
    </div>
  );
}

/** Shown when the connected wallet is on another network — one click to switch (or add) HashKey Chain. */
function NetworkBanner() {
  const { t } = useSettings();
  const w = useWallet();
  if (!w.wrongNetwork) return null;
  return (
    <div className="net-banner" role="alert">
      <span className="net-banner-dot" />
      <span>{t("wrongNetBanner", { net: w.targetChainName ?? "" })}</span>
      <button className="btn sm primary" onClick={w.switchNetwork} disabled={w.switching}>
        {w.switching ? t("switching") : t("wrongNetwork", { net: w.targetChainName ?? "" })}
      </button>
    </div>
  );
}

function Kpi({ label, value, sub, mono }: { label: string; value: string; sub?: string; mono?: boolean }) {
  return (
    <div className="kpi">
      <span className="kpi-label">{label}</span>
      <span className={`kpi-value ${mono ? "mono" : ""}`}>{value}</span>
      {sub && <span className="kpi-sub">{sub}</span>}
    </div>
  );
}

function PanelHead({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="panel-head">
      <h2>{title}</h2>
      {sub && <span>{sub}</span>}
    </div>
  );
}

function Approvals({ reqs, canApprove, onDone }: { reqs: ApprovalReq[]; canApprove: boolean; onDone: (id: string) => void }) {
  const { t } = useSettings();
  const [err, setErr] = useState<string | null>(null);
  if (!reqs.length || !canApprove) return null;
  const r = reqs[0];
  const act = async (ok: boolean) => {
    try {
      await api.approve(r.id, ok);
      onDone(r.id);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="modal-wrap" role="dialog" aria-modal="true">
      <div className="modal">
        <div className="eyebrow">{t("approvalTitle")} · {r.stage}</div>
        <h3>{r.memo}</h3>
        <div className="modal-amt mono">${r.usd}</div>
        <div className="kv">
          <div><span>pay_to</span><span className="mono">{r.payTo}</span></div>
          <div><span>payer</span><span className="mono">{r.payer}</span></div>
          <div><span>token_total_raw</span><span className="mono">{r.tokenTotalRaw}</span></div>
        </div>
        {err && <p className="note warn">{err}</p>}
        <div className="modal-actions">
          <button className="btn ghost" onClick={() => act(false)}>{t("decline")}</button>
          <button className="btn primary" onClick={() => act(true)}>{t("approve")}</button>
        </div>
      </div>
    </div>
  );
}
