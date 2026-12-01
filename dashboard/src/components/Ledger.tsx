import { useEffect } from "react";
import type { Lens, Mandate, TokenInfo } from "../store";
import { BAD_STAGES, LIFECYCLE, ago, fromRaw, num, progress, short, tokenBy } from "../store";
import { Sealed } from "./Sealed";
import { useSettings } from "../lib/settings";
import type { TKey } from "../lib/i18n";

export interface IntentView { pair: string; amountIn: string; minOut: string; usd?: number }

export function describeIntent(intent: any, tokens?: Record<string, TokenInfo>): IntentView | undefined {
  if (!intent?.tokenIn) return undefined;
  const a = tokenBy(intent.tokenIn, tokens), b = tokenBy(intent.tokenOut, tokens);
  if (!a || !b) return undefined;
  const amt = fromRaw(intent.amountIn, a.decimals);
  return { pair: `${a.symbol}→${b.symbol}`, amountIn: `${num(amt, 4)} ${a.symbol}`, minOut: `${num(fromRaw(intent.minAmountOut, b.decimals), 6)} ${b.symbol}`, usd: a.symbol === "USDC" ? amt : undefined };
}

export function Track({ m }: { m: Mandate }) {
  const { t } = useSettings();
  const p = progress(m);
  return (
    <div className="track" aria-label={`lifecycle: ${m.stage}`}>
      {LIFECYCLE.map((label, i) => {
        const done = i <= p.reached;
        const stop = p.stoppedAt === i;
        const live = !p.stoppedAt && i === p.reached + 1 && m.stage !== "settled";
        return <span key={label} className={`seg ${done ? "done" : ""} ${stop ? "stop" : ""} ${live ? "live" : ""}`} title={stop && p.gate ? `${t("stopped")} · ${t(p.gate)}` : t(`lc_${label}` as TKey)} />;
      })}
    </div>
  );
}

export function StageTag({ m }: { m: Mandate }) {
  const { t } = useSettings();
  const p = progress(m);
  if (m.stage === "settled") return <span className="tag good">{t("settled")}</span>;
  if (BAD_STAGES.includes(m.stage)) { const label = `${t("stopped")} · ${p.gate ? t(p.gate) : ""}`; return <span className="tag stop" title={label}>{label}</span>; }
  return <span className="tag live">{t(`st_${m.stage}` as TKey)}</span>;
}

export function Ledger({ mandates, lens, intents, wantIntent, tokens, onOpen, selected }: {
  mandates: Mandate[]; lens: Lens; intents: Record<string, IntentView | null>; wantIntent: (id: string) => void;
  tokens?: Record<string, TokenInfo>; onOpen: (id: string) => void; selected?: string;
}) {
  const { t } = useSettings();
  const rows = mandates.slice(0, 60);
  useEffect(() => {
    if (lens !== "auditor") return;
    for (const m of rows) if (m.sealedIntentHash && intents[m.mandateId] === undefined) wantIntent(m.mandateId);
  }, [lens, rows.map((r) => r.mandateId).join()]);

  if (!rows.length) return <div className="empty">{t("noMandates")}</div>;
  return (
    <div className="ledger" role="table">
      <div className="lrow head" role="row">
        <span>{t("colMandate")}</span><span>{t("colLifecycle")}</span><span>{t("colTrade")}</span><span>{t("colSize")}</span><span className="r">{t("colRisk")}</span><span className="r">{t("colProof")}</span><span className="r">{t("colAge")}</span>
      </div>
      {rows.map((m) => {
        const revealed = !!m.pair; // executed → the reveal is public on-chain
        const iv = intents[m.mandateId] ?? undefined;
        return (
          <button key={m.mandateId} role="row" className={`lrow ${selected === m.mandateId ? "sel" : ""}`} onClick={() => onOpen(m.mandateId)} data-label-trade={t("colTrade")}>
            <span className="mono id">{m.mandateId.startsWith("local-") ? t("preChain") : short(m.mandateId, 6)}</span>
            <span className="lc"><Track m={m} /><StageTag m={m} /></span>
            <span><Sealed lens={lens} reveal={revealed} value={revealed ? m.pair : iv?.pair} seed={m.sealedIntentHash ?? m.commitment} len={9} /></span>
            <span className="mono"><Sealed lens={lens} reveal={revealed} value={revealed ? `${num(m.amountIn ?? 0, 4)}` : iv?.amountIn} seed={m.reasonsHash ?? m.sealedIntentHash} len={10} /></span>
            <span className="r mono">{m.riskScore ?? "—"}</span>
            <span className="r mono muted">{m.provingMs ? `${(m.provingMs / 1000).toFixed(2)}s` : "—"}</span>
            <span className="r mono muted">{ago(m.createdAt)}</span>
          </button>
        );
      })}
    </div>
  );
}
