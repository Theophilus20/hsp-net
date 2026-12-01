import { useCallback, useEffect, useState } from "react";
import { parseEther, parseUnits, type Address } from "viem";
import { useWallet } from "../lib/wallet";
import { useSettings } from "../lib/settings";
import { erc20Abi, governorAbi, mintAbi, vaultAbi } from "../lib/abis";
import { roleLabel, type TKey } from "../lib/i18n";
import { api, num, short, type RiskState, type VaultSummary } from "../store";

type Policy = { maxPositionBps: number; maxDailyDrawdownBps: number; maxSlippageBps: number; minRiskScore: number; maxTradesPerDay: number; cooldownSeconds: number; maxMandateTTL: number };
type Funds = Record<string, { address: Address; gas: string; usdc: string }>;
const GAS_ROLES = ["signal", "risk", "execution", "settlement", "guardian"];

/** The owner's console for ONE vault. Every capital action is a transaction signed in the owner's wallet. */
export function OperatorPanel({ meta, target, risk, explorer, chainId, onChanged }: { meta: any; target: VaultSummary; risk?: RiskState; explorer?: string; chainId?: number; onChanged: () => void }) {
  const { t, setViewKey, viewKey } = useSettings();
  const w = useWallet();
  const usdc = meta?.deployment?.tokens?.USDC?.address as Address | undefined;
  const vault = target.vault as Address;
  const governor = target.governor as Address;
  const testnet = chainId !== 177;
  const [amt, setAmt] = useState("1000");
  const [busy, setBusy] = useState<TKey | null>(null);
  const [log, setLog] = useState<Array<{ key: TKey; detail?: string; hash?: string; err?: boolean }>>([]);
  const [draft, setDraft] = useState<Policy | null>(null);
  const [queued, setQueued] = useState<{ eta: number; exists: boolean } | null>(null);
  const [funds, setFunds] = useState<Funds | null>(null);

  const pol = risk?.policy as Policy | undefined;
  useEffect(() => setDraft(null), [vault]);
  useEffect(() => {
    if (pol && !draft) setDraft({ ...pol });
  }, [pol, draft]);
  useEffect(() => {
    w.read<readonly [Policy, bigint, bigint, boolean]>({ address: governor, abi: governorAbi, functionName: "queuedPolicy" })
      .then((q) => setQueued({ eta: Number(q[2]), exists: q[3] }))
      .catch(() => undefined);
  }, [governor, busy, w]);
  const loadFunds = useCallback(() => api.vault(vault).then((d) => setFunds(d.funds)).catch(() => undefined), [vault]);
  useEffect(() => {
    void loadFunds();
    const id = setInterval(loadFunds, 15_000);
    return () => clearInterval(id);
  }, [loadFunds]);

  const run = async (label: TKey, fn: () => Promise<string | void>) => {
    setBusy(label);
    try {
      const hash = await fn();
      setLog((l) => [{ key: label, hash: hash || undefined }, ...l].slice(0, 6));
      onChanged();
    } catch (e) {
      setLog((l) => [{ key: label, detail: String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).slice(0, 180), err: true }, ...l].slice(0, 6));
    } finally {
      setBusy(null);
    }
  };

  const deposit = () => run("deposit", async () => {
    const value = parseUnits(amt || "0", 6);
    const allowance = await w.read<bigint>({ address: usdc!, abi: erc20Abi, functionName: "allowance", args: [w.address!, vault] });
    if (allowance < value) await w.write({ address: usdc!, abi: erc20Abi, functionName: "approve", args: [vault, value] });
    return w.write({ address: vault, abi: vaultAbi, functionName: "deposit", args: [usdc!, value] });
  });
  const withdraw = () => run("withdraw", async () => {
    const held = risk?.positions?.USDC?.amount ?? 0;
    if (Number(amt || 0) > held) throw new Error(t("withdrawTooMuch", { n: held.toLocaleString("en-US", { maximumFractionDigits: 2 }) }));
    return w.write({ address: vault, abi: vaultAbi, functionName: "withdraw", args: [usdc!, w.address!, parseUnits(amt || "0", 6)] });
  });
  const faucet = () => run("getTestUsdc", () => w.write({ address: usdc!, abi: mintAbi, functionName: "mint", args: [w.address!, parseUnits("10000", 6)] }));
  const pauseToggle = () => run(risk?.paused ? "resume" : "pause", () => w.write({ address: governor, abi: governorAbi, functionName: risk?.paused ? "unpause" : "pause" }));
  const autopilot = () => run("autopilot", async () => { await api.autopilot(vault, !target.autopilot); });
  const myKey = () => run("useMyKey", async () => { setViewKey(await api.auditorKey(vault)); });
  const topUpAmt = testnet ? "0.004" : "0.01";
  const topUp = () => run("topUp", async () => {
    let last: string | undefined;
    for (const r of GAS_ROLES) {
      const a = funds?.[r]?.address ?? (target.agents[r]?.address as Address);
      if (!a) continue;
      // Signal pays for every proposal (rejected ones too), so it gets a double share
      const want = parseEther(r === "guardian" ? (Number(topUpAmt) / 4).toString() : r === "signal" ? (Number(topUpAmt) * 2).toString() : topUpAmt);
      if (funds && parseEther(funds[r].gas) >= want) continue;
      last = await w.sendValue(a, want);
    }
    // test networks: agents also need a little USDC to pay each other's HSP fees (sandbox USDC is public-mint)
    if (testnet && usdc) {
      for (const r of ["signal", "execution", "treasury"]) {
        const f = funds?.[r];
        const a = f?.address ?? (target.agents[r]?.address as Address);
        if (!a || (f && Number(f.usdc) >= 100)) continue;
        last = await w.write({ address: usdc, abi: mintAbi, functionName: "mint", args: [a, parseUnits("500", 6)] });
      }
    }
    await loadFunds();
    return last;
  });

  const stricter = (a: Policy, b: Policy) =>
    a.maxPositionBps <= b.maxPositionBps && a.maxDailyDrawdownBps <= b.maxDailyDrawdownBps && a.maxSlippageBps <= b.maxSlippageBps &&
    a.minRiskScore >= b.minRiskScore && a.maxTradesPerDay <= b.maxTradesPerDay && a.cooldownSeconds >= b.cooldownSeconds && a.maxMandateTTL <= b.maxMandateTTL;
  const isTighter = !!(draft && pol && stricter(draft, pol));
  const changed = !!(draft && pol && JSON.stringify(draft) !== JSON.stringify(pol));

  const applyPolicy = () => run(isTighter ? "tighten" : "queue", async () => {
    if (isTighter) return w.write({ address: governor, abi: governorAbi, functionName: "tightenPolicy", args: [draft] });
    const root = await w.read<bigint>({ address: governor, abi: governorAbi, functionName: "policyRoot" });
    return w.write({ address: governor, abi: governorAbi, functionName: "queuePolicy", args: [draft, root] });
  });
  const activate = () => run("activate", () => w.write({ address: governor, abi: governorAbi, functionName: "activateQueuedPolicy" }));

  const field = (key: keyof Policy, label: string, scale = 1, step = 1) => (
    <label className="op-field">
      <span>{label}</span>
      <input
        type="number"
        inputMode="decimal"
        step={step}
        value={draft ? +(draft[key] / scale).toFixed(2) : ""}
        onChange={(e) => draft && setDraft({ ...draft, [key]: Math.round(Number(e.target.value) * scale) })}
      />
    </label>
  );

  return (
    <div className="operator">
      {(target.lowGas || risk?.lowGas) && <div className="locked-bar err">{t("lowGasWarn")}</div>}
      <div className="op-grid">
        <section className="op-card">
          <h3>{t("deposit")} / {t("withdraw")}</h3>
          <label className="op-field wide">
            <span>{t("amountUsdc")}</span>
            <input type="number" inputMode="decimal" min="0" value={amt} onChange={(e) => setAmt(e.target.value)} />
          </label>
          <div className="op-actions">
            <button className="btn primary" disabled={!!busy || !usdc} onClick={deposit}>{busy === "deposit" ? "…" : t("deposit")}</button>
            <button className="btn" disabled={!!busy || !usdc} onClick={withdraw}>{busy === "withdraw" ? "…" : t("withdraw")}</button>
            {testnet && <button className="btn ghost" disabled={!!busy || !usdc} onClick={faucet}>{busy === "getTestUsdc" ? "…" : t("getTestUsdc")}</button>}
          </div>
        </section>

        <section className="op-card">
          <h3>{risk?.paused ? t("tradingPaused") : t("tradingOn")}</h3>
          <div className="op-actions">
            <button className={`btn ${risk?.paused ? "primary" : "danger"}`} disabled={!!busy} onClick={pauseToggle}>{risk?.paused ? t("resume") : t("pause")}</button>
            <button className={`btn ${target.autopilot ? "" : "primary"}`} disabled={!!busy || !target.hosted} onClick={autopilot}>
              {t("autopilot")}: {target.autopilot ? t("on") : t("off")}
            </button>
            <button className="btn ghost" disabled={!!busy || !target.hosted} onClick={myKey}>{t("useMyKey")}</button>
          </div>
          {viewKey && log[0]?.key === "useMyKey" && !log[0].err && <p className="pop-note">{t("myKeyLoaded")}</p>}
        </section>

        <section className="op-card span2">
          <h3>{t("limits")}</h3>
          <div className="op-fields">
            {field("maxPositionBps", t("maxTrade"), 100, 0.5)}
            {field("maxSlippageBps", t("maxSlip"), 100, 0.05)}
            {field("minRiskScore", t("riskFloor"), 1, 100)}
            {field("cooldownSeconds", t("cooldown"))}
            {field("maxTradesPerDay", t("tradesDay"))}
          </div>
          <div className="op-actions">
            <button className="btn primary" disabled={!!busy || !changed} onClick={applyPolicy}>{changed ? (isTighter ? t("tighten") : t("queue")) : t("limits")}</button>
            {queued?.exists && (
              <button className="btn" disabled={!!busy || Date.now() / 1000 < queued.eta} onClick={activate}>
                {Date.now() / 1000 < queued.eta ? t("queued", { t: new Date(queued.eta * 1000).toLocaleString() }) : t("activate")}
              </button>
            )}
          </div>
        </section>

        {target.hosted && (
          <section className="op-card span2">
            <h3>{t("agentsGas")}</h3>
            <div className="agent-funds">
              {["signal", "risk", "execution", "settlement", "guardian", "treasury"].map((r) => {
                const f = funds?.[r];
                const low = f && ((GAS_ROLES.includes(r) && Number(f.gas) < (r === "guardian" ? 0.0005 : 0.0015)) || (["signal", "execution", "treasury"].includes(r) && Number(f.usdc) < 2));
                return (
                  <div key={r} className={low ? "low" : ""}>
                    <span className="cap">{roleLabel(t, r)}</span>
                    {explorer && f ? <a className="mono" href={`${explorer}/address/${f.address}`} target="_blank" rel="noreferrer">{short(f.address, 4)}</a> : <span className="mono">{short(target.agents[r]?.address, 4)}</span>}
                    <span className="mono muted">{f ? `${num(f.gas, 4)} HSK · ${num(f.usdc, 2)} USDC` : "…"}</span>
                  </div>
                );
              })}
            </div>
            <div className="op-actions">
              <button className="btn" disabled={!!busy} onClick={topUp}>{busy === "topUp" ? "…" : t("topUp")}</button>
              <span className="pop-note">{t(testnet ? "fundEachTest" : "fundEach", { amt: topUpAmt })}</span>
            </div>
          </section>
        )}
      </div>
      {log.length > 0 && (
        <ul className="op-log">
          {log.map((l, i) => (
            <li key={i} className={l.err ? "err" : ""}>
              {t(l.key)} · {l.err ? l.detail : t("txConfirmed")}
              {l.hash && (explorer ? <a href={`${explorer}/tx/${l.hash}`} target="_blank" rel="noreferrer" className="mono"> {short(l.hash, 6)} ↗</a> : <span className="mono"> {short(l.hash, 6)}</span>)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
