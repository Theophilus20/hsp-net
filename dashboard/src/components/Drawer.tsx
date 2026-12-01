import { useEffect, useState } from "react";
import type { Lens, Mandate, Payment, TokenInfo } from "../store";
import { fromRaw, num, progress, short, tokenBy, usd } from "../store";
import { useSettings } from "../lib/settings";
import { useAudit } from "../lib/audit";
import type { TKey } from "../lib/i18n";
import { describeIntent, StageTag, Track } from "./Ledger";
import { Lock, Sealed } from "./Sealed";

function Hash({ v, explorer, kind = "tx" }: { v?: string; explorer?: string; kind?: "tx" | "address" }) {
  const { t } = useSettings();
  const [copied, setCopied] = useState(false);
  if (!v) return <span className="muted">—</span>;
  return (
    <span className="hash">
      {explorer ? <a href={`${explorer}/${kind}/${v}`} target="_blank" rel="noreferrer" className="mono">{short(v, 8)}</a> : <span className="mono">{short(v, 8)}</span>}
      <button className="icon" title={t("copy")} aria-label={t("copy")} onClick={() => { navigator.clipboard?.writeText(v); setCopied(true); setTimeout(() => setCopied(false), 900); }}>{copied ? "✓" : "⧉"}</button>
    </span>
  );
}

export function Drawer({ m, lens, setLens, payments, explorer, tokens, onClose }: {
  m: Mandate; lens: Lens; setLens: (l: Lens) => void; payments: Payment[]; explorer?: string; tokens?: Record<string, TokenInfo>; onClose: () => void;
}) {
  const { t, viewKey } = useSettings();
  const audit = useAudit(m.mandateId, viewKey, lens === "auditor", m.stage) as any;
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const pays = payments.filter((p) => p.mandateId === m.mandateId).sort((a, b) => a.ts - b.ts);
  const p = progress(m);
  const zkBlocked = p.gate === "gateZk";
  const intent = audit?.intent?.plaintext ?? audit?.decisionLog?.plaintext?.intent;
  const iv = describeIntent(intent, tokens);
  const reasons = audit?.riskReasons?.plaintext;
  const dlog = audit?.decisionLog?.plaintext;
  const revealed = !!m.pair;
  const gateTag = p.gate ? <span className="tag stop">{t("stopped")} · {t(p.gate)}</span> : null;

  const steps: Array<{ label: string; detail: React.ReactNode; tx?: string; state: "done" | "stop" | "todo" }> = [
    {
      label: t("dStep1"),
      detail: m.provingMs ? t("dStep1d", { s: (m.provingMs / 1000).toFixed(2) }) : zkBlocked ? t("dStep1x") : "—",
      state: p.stoppedAt === 1 && zkBlocked ? "stop" : p.reached >= 0 ? "done" : "todo",
    },
    { label: t("dStep2"), detail: t("dStep2d"), tx: m.txs?.propose, state: p.reached >= 1 ? "done" : p.stoppedAt === 1 && !zkBlocked ? "stop" : "todo" },
    {
      label: t("dStep3"),
      detail: pays[0] ? t("dStep3d", { usd: pays[0].usd, addr: short(pays[0].payTo, 4), status: pays[0].status.replace("payment-", "") }) : "—",
      tx: pays[0]?.txHash, state: p.reached >= 2 ? "done" : "todo",
    },
    { label: t("dStep4"), detail: m.riskScore !== undefined ? t("dStep4d", { score: m.riskScore }) : "—", tx: m.txs?.attest, state: p.reached >= 3 ? "done" : p.stoppedAt === 3 ? "stop" : "todo" },
    { label: t("dStep5"), detail: revealed ? `${m.pair} · ${num(m.amountIn ?? 0)} → ${num(m.amountOut ?? 0, 6)}` : p.stoppedAt === 4 ? m.note : "—", tx: m.txs?.execute, state: p.reached >= 4 ? "done" : p.stoppedAt === 4 ? "stop" : "todo" },
    { label: t("dStep6"), detail: m.logHash ? t("dStep6d") : "—", tx: m.txs?.settle, state: p.reached >= 5 ? "done" : "todo" },
  ];

  const metricLabel = (k: string) => { const key = `m_${k}` as TKey; const v = t(key); return v === key ? k : v; };

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" aria-label={t("dMandate")}>
        <header className="d-head">
          <div>
            <div className="eyebrow">{t("dMandate")}</div>
            <div className="d-id">{m.mandateId.startsWith("local-") ? <span className="mono muted">{t("preChain")}</span> : <Hash v={m.mandateId} />}</div>
          </div>
          <StageTag m={m} />
          <button className="icon close" onClick={onClose} aria-label={t("close")}>✕</button>
        </header>
        <Track m={m} />

        <div className="lens-switch small" role="tablist">
          <button role="tab" aria-selected={lens === "public"} className={lens === "public" ? "on" : ""} onClick={() => setLens("public")}>{t("lensPublic")}</button>
          <button role="tab" aria-selected={lens === "auditor"} className={lens === "auditor" ? "on" : ""} onClick={() => setLens("auditor")}>{t("lensAuditor")}</button>
        </div>

        <section className="d-sec">
          <h4>{t("dTrade")}</h4>
          <div className="kv">
            <div><span>{t("dPair")}</span><Sealed lens={lens} reveal={revealed} value={revealed ? m.pair : iv?.pair} seed={m.sealedIntentHash} /></div>
            <div><span>{t("dAmountIn")}</span><Sealed lens={lens} reveal={revealed} value={revealed ? num(m.amountIn ?? 0) : iv?.amountIn} seed={m.commitment} /></div>
            <div><span>{t("dLimit")}</span><Sealed lens={lens} value={iv?.minOut} seed={m.reasonsHash ?? m.sealedIntentHash} /></div>
            {revealed && <div><span>{t("dFilled")}</span><span className="mono">{num(m.amountOut ?? 0, 6)}</span></div>}
          </div>
          {!revealed && lens === "public" && (
            <p className="note"><Lock /> {t("dNotRevealed")} {m.stage === "settled" || p.stoppedAt ? t("dNeverRevealed") : t("dWillReveal")}</p>
          )}
        </section>

        <section className="d-sec">
          <h4>{t("dLifecycle")}</h4>
          <ol className="steps">
            {steps.map((st) => (
              <li key={st.label} className={st.state}>
                <span className="dot" />
                <div>
                  <div className="st-label">{st.label}{st.state === "stop" && gateTag}</div>
                  <div className="st-detail">{st.detail}</div>
                </div>
                {st.tx && <Hash v={st.tx} explorer={explorer} />}
              </li>
            ))}
          </ol>
          {m.note && p.stoppedAt !== undefined && <p className="note warn">{m.note}</p>}
        </section>

        {lens === "public" ? (
          <section className="d-sec">
            <h4>{t("dFootprint")} <span className="muted">· {t("dFootprintSub")}</span></h4>
            <div className="kv mono-v">
              <div><span>{t("dCommitment")}</span><span className="mono">{m.commitment ? short("0x" + BigInt(m.commitment).toString(16).padStart(64, "0"), 10) : "—"}</span></div>
              <div><span>{t("dSealedHash")}</span><span className="mono">{short(m.sealedIntentHash, 10)}</span></div>
              <div><span>{t("dReasonsHash")}</span><span className="mono">{short(m.reasonsHash, 10)}</span></div>
              <div><span>{t("dLogHash")}</span><span className="mono">{short(m.logHash, 10)}</span></div>
              {pays.map((pp) => <div key={pp.flowId}><span>{pp.memo}</span><span className="mono">${pp.usd} → {short(pp.payTo, 4)}</span></div>)}
            </div>
          </section>
        ) : (
          <>
            {!viewKey && <section className="d-sec"><p className="note"><Lock /> {t("auditorKeyNeeded")}</p></section>}
            {viewKey && !audit && <section className="d-sec"><p className="note"><Lock /> {t("dDecrypting")}</p></section>}
            {reasons && (
              <section className="d-sec">
                <h4>{t("dReasoning")} <span className="muted">· {t("dReasoningSub")}</span></h4>
                <div className="score-row">
                  <div className="score"><b>{reasons.score}</b><span>{t("dFinal")}</span></div>
                  <div className="score"><b>{reasons.quantScore}</b><span>{t("dQuant")}</span></div>
                  {reasons.llmScore !== undefined && <div className="score"><b>{reasons.llmScore}</b><span>{reasons.llmModel ?? "model"}</span></div>}
                  <div className={`verdict ${reasons.approve ? "good" : "stop"}`}>{reasons.approve ? t("dApproved") : t("dRejected")}</div>
                </div>
                <div className="metrics">
                  {Object.entries(reasons.metrics ?? {}).map(([k, v]) => <div key={k}><span>{metricLabel(k)}</span><b className="mono">{String(v)}</b></div>)}
                </div>
                {reasons.flags?.length > 0 && <ul className="flags">{reasons.flags.map((f: string) => <li key={f}>{f}</li>)}</ul>}
                <div className="eyebrow" style={{ marginTop: 8 }}>{t("agentOutput")}</div>
                <ul className="reasons">{(reasons.reasons ?? []).map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
                {reasons.thesis && <blockquote className="thesis"><span>{t("dThesis")}</span>{reasons.thesis}</blockquote>}
              </section>
            )}
            {dlog?.hsp && (
              <section className="d-sec">
                <h4>{t("dReceipts")} <span className="muted">· {t("dReceiptsSub")}</span></h4>
                <div className="receipts">
                  {dlog.hsp.map((r: any) => (
                    <div key={r.flowId}>
                      <b className="mono">${r.usd}</b>
                      <span className="mono">{short(r.payer, 4)} → {short(r.payTo, 4)}</span>
                      <span className="muted">{r.status.replace("payment-", "")}</span>
                      <Hash v={r.txHash || undefined} explorer={explorer} />
                    </div>
                  ))}
                </div>
                {intent && (
                  <div className="kv mono-v" style={{ marginTop: 10 }}>
                    <div><span>tokenIn</span><span className="mono">{tokenBy(intent.tokenIn, tokens)?.symbol} {short(intent.tokenIn, 4)}</span></div>
                    <div><span>amountIn (raw)</span><span className="mono">{intent.amountIn}</span></div>
                    <div><span>salt</span><span className="mono">{short("0x" + BigInt(intent.salt).toString(16), 8)}</span></div>
                    {dlog.execution && <div><span>{t("dNavAfter")}</span><span className="mono">{usd(fromRaw(dlog.execution.navAfter, 6), 2)}</span></div>}
                  </div>
                )}
              </section>
            )}
            {audit && !reasons && !dlog && (
              <section className="d-sec">
                <h4>{t("dSealedIntent")} <span className="muted">· {t("dSealedIntentSub")}</span></h4>
                {iv ? (
                  <div className="kv">
                    <div><span>{t("dPair")}</span><span className="plain">{iv.pair}</span></div>
                    <div><span>{t("dAmountIn")}</span><span className="plain">{iv.amountIn}</span></div>
                    <div><span>{t("dLimit")}</span><span className="plain">{iv.minOut}</span></div>
                  </div>
                ) : <p className="note">{t("dNoIntent")}</p>}
                {zkBlocked && <p className="note warn">{t("dZkBlocked")}</p>}
              </section>
            )}
          </>
        )}
      </aside>
    </>
  );
}
