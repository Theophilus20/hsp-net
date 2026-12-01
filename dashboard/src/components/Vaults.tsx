import { useEffect, useState } from "react";
import type { Address } from "viem";
import { useSettings } from "../lib/settings";
import { useWallet, openWalletMenu } from "../lib/wallet";
import { factoryAbi } from "../lib/abis";
import { roleLabel } from "../lib/i18n";
import { api, short, usd, type VaultSummary } from "../store";

const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export function vaultName(t: ReturnType<typeof useSettings>["t"], v: VaultSummary | undefined, me?: string | null) {
  if (!v) return "—";
  if (v.demo) return t("vaultDemo");
  // "My vault #n" counts the connected wallet's OWN vaults (1, 2, …); the factory-wide id is not shown here
  return same(v.owner, me) ? t("vaultMine", { n: (v.ownerIndex ?? 0) + 1 }) : t("vaultOther", { n: v.id });
}

/**
 * The vault switcher: the public demo vault, the connected wallet's own vaults, and (on demand) any
 * other vault. Every panel below shows ONLY the selected vault.
 */
export function VaultBar({ vaults, selected, onSelect, onCreate }: { vaults: VaultSummary[]; selected?: string; onSelect: (v: string) => void; onCreate: () => void }) {
  const { t } = useSettings();
  const w = useWallet();
  const demo = vaults.find((v) => v.demo);
  const mine = vaults.filter((v) => !v.demo && same(v.owner, w.address));
  const cur = vaults.find((v) => same(v.vault, selected));
  const chip = (v: VaultSummary) => (
    <button key={v.vault} className={`vchip ${same(v.vault, selected) ? "on" : ""} ${v.demo ? "demo" : same(v.owner, w.address) ? "mine" : ""}`} onClick={() => onSelect(v.vault)} aria-pressed={same(v.vault, selected)}>
      <span className={`vdot ${v.state?.paused ? "paused" : v.lowGas ? "low" : "live"}`} />
      {vaultName(t, v, w.address)}
      {v.state && <span className="muted mono">{usd(v.state.nav)}</span>}
    </button>
  );
  return (
    <section className="vaultbar" aria-label={t("viewing")} data-tour="vaultbar">
      <span className="eyebrow">{t("viewing")}</span>
      <div className="vchips">
        {demo && chip(demo)}
        {mine.map(chip)}
      </div>
      <button className="btn primary sm vcreate" onClick={() => (w.address ? onCreate() : openWalletMenu())}>
        + {t("createVault")}
      </button>
      {cur && !cur.demo && !same(cur.owner, w.address) && <p className="vnote">{t("readOnlyVault")}</p>}
    </section>
  );
}

type Profiles = Record<"conservative" | "balanced" | "aggressive", { maxPositionBps: number; maxDailyDrawdownBps: number; maxSlippageBps: number; minRiskScore: number; maxTradesPerDay: number; cooldownSeconds: number; maxMandateTTL: number }>;
interface Provision {
  index: number; factory: Address; guardian: Address; sponsored: boolean;
  agents: Array<{ agent: Address; role: number; encPubKey: `0x${string}`; stealthMetaAddress: `0x${string}`; metadataURI: string }>;
  roles: Record<string, Address>; profiles: Profiles;
}

/** "Create my vault": one wallet transaction to the owner-less VaultFactory. */
export function CreateVault({ chainId, onClose, onCreated, refresh }: { chainId?: number; onClose: () => void; onCreated: (vault: string) => void; refresh: () => Promise<any> }) {
  const { t } = useSettings();
  const w = useWallet();
  const [prov, setProv] = useState<Provision | null>(null);
  const [profile, setProfile] = useState<keyof Profiles>("balanced");
  const [busy, setBusy] = useState<"tx" | "index" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!w.address) return;
    api.provision(w.address).then(setProv).catch((e) => setErr(e.message));
  }, [w.address]);

  const create = async () => {
    if (!prov || !w.address) return;
    setErr(null);
    setBusy("tx");
    try {
      const before = new Set(((await refresh())?.vaults as VaultSummary[] | undefined)?.map((v) => v.vault.toLowerCase()) ?? []);
      await w.write({ address: prov.factory, abi: factoryAbi, functionName: "createVault", args: [prov.profiles[profile], prov.agents, prov.guardian] });
      setBusy("index");
      // the server picks the new vault up from the factory's VaultCreated event within a tick or two
      for (let i = 0; i < 40; i++) {
        const m = await refresh();
        const nv = (m?.vaults as VaultSummary[] | undefined)?.find((v) => !before.has(v.vault.toLowerCase()) && same(v.owner, w.address));
        if (nv) {
          await w.refreshSession();
          setDone(true);
          onCreated(nv.vault);
          break;
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
    } catch (e) {
      setErr(String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).slice(0, 200));
    } finally {
      setBusy(null);
    }
  };

  const pct = (bps: number) => (bps / 100).toFixed(bps % 100 ? 1 : 0);
  const PROFILE_KEYS = { conservative: "profConservative", balanced: "profBalanced", aggressive: "profAggressive" } as const;
  return (
    <div className="modal-wrap" role="dialog" aria-modal="true" aria-labelledby="cv-title" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal create-vault">
        <button className="btn ghost icon-btn modal-x" onClick={onClose} disabled={!!busy} aria-label="close">✕</button>
        <div className="eyebrow">VaultFactory</div>
        <h3 id="cv-title">{t("createTitle")}</h3>
        <p className="muted">{t("createSub")}</p>
        {!w.address ? (
          <button className="btn primary" onClick={openWalletMenu}>{t("connectToCreate")}</button>
        ) : done ? (
          <p className="note good">{t("createDone")}</p>
        ) : (
          <>
            <span className="set-label">{t("profile")}</span>
            <div className="profiles">
              {prov && (Object.keys(PROFILE_KEYS) as Array<keyof Profiles>).map((k) => {
                const p = prov.profiles[k];
                return (
                  <button key={k} className={`profile ${profile === k ? "on" : ""}`} onClick={() => setProfile(k)} aria-pressed={profile === k}>
                    <strong>{t(PROFILE_KEYS[k])}</strong>
                    <span>{t("profLine", { pos: pct(p.maxPositionBps), dd: pct(p.maxDailyDrawdownBps), slip: pct(p.maxSlippageBps), floor: p.minRiskScore })}</span>
                  </button>
                );
              })}
            </div>
            {prov && (
              <>
                <span className="set-label">{t("yourAgents")}</span>
                <div className="agent-list">
                  {["signal", "risk", "execution", "settlement", "guardian", "auditor", "treasury"].map((r) => (
                    <div key={r}><span className="cap">{roleLabel(t, r)}</span><span className="mono">{short(prov.roles[r], 5)}</span></div>
                  ))}
                </div>
                <p className="pop-note">{chainId === 177 ? t("mainnetFundNote") : prov.sponsored ? t("sponsoredNote") : t("unsponsoredNote")}</p>
              </>
            )}
            {err && <p className="note warn">{err}</p>}
            <div className="modal-actions">
              <button className="btn ghost" onClick={onClose} disabled={!!busy}>{t("cancel")}</button>
              <button className="btn primary" onClick={create} disabled={!prov || !!busy}>
                {busy === "tx" ? t("creating") : busy === "index" ? t("waitingIndex") : t("createVault")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
