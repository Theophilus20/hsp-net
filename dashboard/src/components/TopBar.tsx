import { useEffect, useRef, useState } from "react";
import { useSettings, type ThemePref } from "../lib/settings";
import { LANGS, type TKey } from "../lib/i18n";
import { startTour } from "./Tour";
import { useWallet, CHAINS } from "../lib/wallet";
import { api, short, explorerFor, type Lens } from "../store";
import { Logo3D } from "./Logo";
import { Lock } from "./Sealed";

const NET_NAME: Record<number, string> = { 133: "HashKey Testnet", 177: "HashKey Chain", 31337: "Local devnet" };

export function TopBar({ lens, setLens, chainId, connected, meta, onDocs }: { lens: Lens; setLens: (l: Lens) => void; chainId?: number; connected: boolean; meta: any; onDocs?: boolean }) {
  const { t } = useSettings();
  const explorer = explorerFor(chainId);
  return (
    <header className="topbar">
      <a className="brand" href="#" aria-label="HSP-Net home">
        <Logo3D size={38} />
        <div className="brand-text">
          <div className="wordmark">HSP<span>·</span>Net</div>
          <div className="tagline">{t("tagline")}</div>
        </div>
      </a>

      {onDocs ? <div className="top-center-title">{t("docs")}</div> : <LensSwitch lens={lens} setLens={setLens} />}

      <div className="top-right">
        <a className={`btn ghost docs-link ${onDocs ? "on" : ""}`} href={onDocs ? "#" : "#/docs/introduction"}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>{onDocs ? <path d="M3 12h18M3 6h18M3 18h12" /> : <><path d="M4 4h11a3 3 0 0 1 3 3v13H7a3 3 0 0 1-3-3z" /><path d="M8 8h6M8 12h6" /></>}</svg>
          <span className="hide-sm">{onDocs ? t("dashboard") : t("docs")}</span>
        </a>
        <a className={`net ${chainId === 31337 ? "local" : ""}`} href={explorer} target="_blank" rel="noreferrer" title={chainId ? `chain ${chainId}` : ""}>
          <span className={`pulse ${connected ? "on" : ""}`} />
          <span className="net-name">{chainId ? NET_NAME[chainId] ?? `chain ${chainId}` : "…"}</span>
        </a>
        <WalletButton chainId={chainId} authRequired={!!meta?.auth?.required} />
        <SettingsMenu demoKeyAvailable={!!meta?.auth?.demoAuditorKey} />
      </div>
    </header>
  );
}

export function LensSwitch({ lens, setLens, compact }: { lens: Lens; setLens: (l: Lens) => void; compact?: boolean }) {
  const { t } = useSettings();
  return (
    <div className={`lens-switch ${compact ? "compact" : ""}`} role="tablist" aria-label="view lens" data-tour={compact ? "lens-m" : "lens"}>
      <button role="tab" aria-selected={lens === "public"} className={lens === "public" ? "on" : ""} onClick={() => setLens("public")}>
        <Lock /> {t("lensPublic")}
      </button>
      <button role="tab" aria-selected={lens === "auditor"} className={lens === "auditor" ? "on" : ""} onClick={() => setLens("auditor")}>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><circle cx="4" cy="6" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.3" /><path d="M6.6 6H11M9.5 6v2" stroke="currentColor" strokeWidth="1.3" /></svg>
        {t("lensAuditor")}
      </button>
      {!compact && <span className="lens-hint">{lens === "public" ? t("lensHintPublic") : t("lensHintAuditor")}</span>}
    </div>
  );
}

function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const on = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    setTimeout(() => document.addEventListener("click", on), 0);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("click", on);
      document.removeEventListener("keydown", esc);
    };
  }, [open, close]);
  return ref;
}

function WalletButton({ chainId, authRequired }: { chainId?: number; authRequired: boolean }) {
  const { t } = useSettings();
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const [copiedAddr, setCopiedAddr] = useState(false);
  const ref = useOutside(open, () => setOpen(false));
  const KEYS = ["walletPending", "walletRejected", "walletUnauthorized", "chooseWallet", "noWallet", "switchRefused", "switchRejected"];
  const err = w.error ? (KEYS.includes(w.error) ? t(w.error as TKey) : w.error.slice(0, 160)) : null;
  void chainId;

  // other "Connect" buttons on the page open this menu
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener("hspnet:open-wallet", on);
    return () => window.removeEventListener("hspnet:open-wallet", on);
  }, []);
  // surface errors (e.g. a request waiting in the wallet) without the user having to open the menu
  useEffect(() => {
    if (w.error) setOpen(true);
  }, [w.error]);

  if (!w.address) {
    const many = w.wallets.length > 1;
    return (
      <div className="wallet" ref={ref} data-tour="wallet">
        <button
          className="btn primary wallet-btn"
          aria-expanded={open}
          onClick={() => {
            if (w.busy === "connecting" || many || !w.hasWallet) setOpen((o) => !o);
            else void w.connect();
          }}
        >
          <WalletIcon /> <span className="hide-sm">{w.busy === "connecting" ? t("connecting") : t("connect")}</span>
        </button>
        {open && (
          <div className="pop wallet-pop">
            {!w.hasWallet && <p className="pop-note">{t("noWallet")}</p>}
            {w.hasWallet && (
              <>
                <span className="set-label">{t("chooseWallet")}</span>
                <div className="wallet-list">
                  {w.wallets.map((x) => (
                    <button key={x.id} className="wallet-opt" disabled={w.busy === "connecting"} onClick={() => void w.connect(x)}>
                      {x.icon ? <img src={x.icon} alt="" width={22} height={22} /> : <WalletIcon />}
                      <span>{x.name}</span>
                      {w.busy === "connecting" && w.walletName === x.name && <span className="muted">{t("connecting")}</span>}
                    </button>
                  ))}
                </div>
              </>
            )}
            {err && <p className="pop-note err">{err}</p>}
            {w.errorDetail && <details className="err-detail"><summary>{t("details")}</summary><code>{w.errorDetail}</code></details>}
          </div>
        )}
      </div>
    );
  }

  const role = w.session?.role;
  return (
    <div className="wallet" ref={ref} data-tour="wallet">
      <button className={`btn wallet-btn ${role ? `signed ${role}` : ""} ${w.wrongNetwork ? "wrong" : ""}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="avatar" style={{ background: avatarGradient(w.address) }} />
        <span className="mono hide-sm">{w.wrongNetwork ? t("wrongNetShort") : short(w.address, 4)}</span>
        {role && !w.wrongNetwork && <span className={`role-chip ${role}`}>{role === "operator" ? t("signedOperator") : t("signedVisitor")}</span>}
      </button>
      {open && (
        <div className="pop wallet-pop">
          <button className="pop-row copy-addr" title={w.address} onClick={() => { navigator.clipboard?.writeText(w.address!); setCopiedAddr(true); setTimeout(() => setCopiedAddr(false), 1200); }}>
            <span className="muted">{t("address")}</span><span className="mono">{short(w.address, 6)} {copiedAddr ? "✓" : "⧉"}</span>
          </button>
          {w.walletName && <div className="pop-row"><span className="muted">{t("wallet")}</span><span>{w.walletName}</span></div>}
          {w.wrongNetwork && (
            <button className="btn" onClick={w.switchNetwork} disabled={w.switching}>
              {w.switching ? t("switching") : t("wrongNetwork", { net: w.targetChainName ?? "" })}
            </button>
          )}
          {!w.session && (
            <>
              <p className="pop-note">{authRequired ? t("redteamLocked") : t("signInHint")}</p>
              <button className="btn primary" onClick={w.signIn} disabled={w.busy === "signing"}>{w.busy === "signing" ? t("signingIn") : t("signIn")}</button>
            </>
          )}
          {w.session && (
            <div className="pop-row">
              <span className={`role-chip ${w.session.role}`}>{w.session.role === "operator" ? t("signedOperator") : t("signedVisitor")}</span>
              {w.session.role !== "operator" && w.session.remaining !== null && <span className="muted">{t("runsLeft", { n: w.session.remaining })}</span>}
            </div>
          )}
          {err && <p className="pop-note err">{err}</p>}
          {w.switchRefused && chainId && CHAINS[chainId] && <ManualNetwork id={chainId} />}
          {w.errorDetail && <details className="err-detail"><summary>{t("details")}</summary><code>{w.errorDetail}</code></details>}
          <button className="btn ghost" onClick={() => { w.disconnect(); setOpen(false); }}>{t("disconnect")}</button>
        </div>
      )}
    </div>
  );
}

function SettingsMenu({ demoKeyAvailable }: { demoKeyAvailable: boolean }) {
  const s = useSettings();
  const { t } = s;
  const [open, setOpen] = useState(false);
  const [keyIn, setKeyIn] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const ref = useOutside(open, () => setOpen(false));
  const load = (hex: string) => {
    try {
      s.setViewKey(hex);
      setKeyIn("");
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="settings" ref={ref} data-tour="settings">
      <button className="btn icon-btn" aria-label={t("settings")} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
      </button>
      {open && (
        <div className="pop settings-pop" role="dialog" aria-label={t("settings")}>
          <div className="set-group">
            <span className="set-label">{t("theme")}</span>
            <div className="seg-ctl">
              {(["system", "dark", "light"] as ThemePref[]).map((x) => (
                <button key={x} className={s.theme === x ? "on" : ""} onClick={() => s.setTheme(x)}>{t(x === "system" ? "themeSystem" : x === "dark" ? "themeDark" : "themeLight")}</button>
              ))}
            </div>
          </div>
          <div className="set-group">
            <span className="set-label">{t("language")}</span>
            <div className="seg-ctl wrap">
              {LANGS.map((l) => <button key={l.id} className={s.lang === l.id ? "on" : ""} onClick={() => s.setLang(l.id)}>{l.label}</button>)}
            </div>
          </div>
          <div className="set-group">
            <span className="set-label">{t("motion")}</span>
            <div className="seg-ctl">
              <button className={s.motion === "full" ? "on" : ""} onClick={() => s.setMotion("full")}>{t("motionFull")}</button>
              <button className={s.motion === "reduced" ? "on" : ""} onClick={() => s.setMotion("reduced")}>{t("motionReduced")}</button>
            </div>
          </div>
          <div className="set-group">
            <button className="btn sm" onClick={() => { setOpen(false); startTour(); }}>{t("tourTake")}</button>
          </div>
          <div className="set-group">
            <span className="set-label">{t("auditorKey")}</span>
            {s.viewKey ? (
              <div className="pop-row">
                <span className="tag good">✓ {t("auditorKeyLoaded")} · {short(s.viewKey.publicHex, 4)}</span>
                <button className="btn ghost sm" onClick={() => s.setViewKey(null)}>{t("auditorKeyClear")}</button>
              </div>
            ) : (
              <>
                <p className="pop-note">{t("auditorKeyHelp")}</p>
                <div className="key-row">
                  <input type="password" autoComplete="off" spellCheck={false} placeholder="0x…" value={keyIn} onChange={(e) => setKeyIn(e.target.value)} aria-label={t("auditorKey")} />
                  <button className="btn sm" disabled={!keyIn} onClick={() => load(keyIn)}>{t("auditorKeyLoad")}</button>
                </div>
                {demoKeyAvailable && (
                  <>
                    <button className="btn sm" onClick={() => api.demoKey().then(load).catch((e) => setErr(e.message))}>{t("auditorKeyDemo")}</button>
                    <p className="pop-note subtle">{t("auditorKeyDemoHelp")}</p>
                  </>
                )}
                {err && <p className="pop-note err">{err}</p>}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Network details for wallets that refuse to add/switch chains automatically. */
function ManualNetwork({ id }: { id: number }) {
  const { t } = useSettings();
  const c = CHAINS[id];
  const [copied, setCopied] = useState<string | null>(null);
  const rows: Array<[string, string]> = [
    [t("netName"), c.name],
    ["RPC URL", c.rpc],
    [t("netChainId"), String(c.id)],
    [t("netSymbol"), c.nativeCurrency.symbol],
    ...(c.explorerUrl ? ([[t("netExplorer"), c.explorerUrl]] as Array<[string, string]>) : []),
  ];
  return (
    <div className="manual-net">
      <span className="set-label">{t("addManually")}</span>
      {rows.map(([k, v]) => (
        <button key={k} className="manual-row" onClick={() => { navigator.clipboard?.writeText(v); setCopied(k); setTimeout(() => setCopied(null), 1000); }}>
          <span className="muted">{k}</span><span className="mono">{v}</span><span className="muted">{copied === k ? "✓" : "⧉"}</span>
        </button>
      ))}
    </div>
  );
}

function WalletIcon() {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="2.5" y="6" width="19" height="14" rx="2.5" /><path d="M16 13h2.5M2.5 10h19M6 6V4.8A1.8 1.8 0 0 1 8.3 3l9.4 2" /></svg>;
}

function avatarGradient(addr: string) {
  const h1 = parseInt(addr.slice(2, 6), 16) % 360;
  const h2 = (h1 + 120 + (parseInt(addr.slice(6, 8), 16) % 90)) % 360;
  return `conic-gradient(from 90deg, hsl(${h1} 60% 55%), hsl(${h2} 60% 50%), hsl(${h1} 60% 55%))`;
}
