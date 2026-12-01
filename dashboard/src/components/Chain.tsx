import { useEffect, useRef, useState } from "react";
import { useSettings } from "../lib/settings";
import type { TKey } from "../lib/i18n";
import type { JournalEntry } from "../store";
import { api, short } from "../store";

const ZERO = "0x0000000000000000000000000000000000000000000000000000000000000000";

export function Chain({ entries, explorer }: { entries: JournalEntry[]; explorer?: string }) {
  const { t } = useSettings();
  const [v, setV] = useState<{ entries: number; valid: boolean; broken: number[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sweep, setSweep] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const shown = entries.slice(-48);

  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollWidth - el.scrollLeft - el.clientWidth < 260) el.scrollLeft = el.scrollWidth;
  }, [entries.length]);

  const verify = async () => {
    setBusy(true);
    setV(null);
    const r = await api.journal();
    setSweep((x) => x + 1);
    setTimeout(() => { setV(r.verification); setBusy(false); }, Math.min(1400, shown.length * 28 + 300));
  };

  return (
    <div className="chainviz">
      <div className="chain-bar">
        <code className="formula">head<sub>i</sub> = keccak256(head<sub>i−1</sub>, i, mandateId, kind, payloadHash, t)</code>
        <div className="chain-actions">
          {v && <span className={`tag ${v.valid ? "good" : "stop"}`}>{v.valid ? `✓ ${t("intact", { n: v.entries })}` : `✕ broken at #${v.broken[0]}`}</span>}
          <button className="btn" onClick={verify} disabled={busy || !entries.length}>{busy ? t("recomputing") : t("recompute")}</button>
        </div>
      </div>
      <div className="blocks" ref={scroller} key={sweep}>
        {shown.map((j, i) => (
          <div key={j.index} className={`blk k-${j.kind.toLowerCase()} ${sweep ? "swept" : ""}`} style={{ animationDelay: `${i * 28}ms` }}>
            {i > 0 && <span className="link" />}
            <div className="blk-top"><span className="mono">#{j.index}</span><span className="kind">{t(`jk_${j.kind}` as TKey)}</span></div>
            <div className="mono head" title={j.head}>{j.head.slice(0, 10)}</div>
            <div className="mono prev" title={`prev ${j.prevHead}`}>↤ {j.prevHead.slice(2, 8)}</div>
            <div className="blk-foot">
              {j.mandateId !== ZERO ? <span className="mono muted">m {short(j.mandateId, 2)}</span> : <span className="muted">{t("system")}</span>}
              {explorer && <a href={`${explorer}/tx/${j.txHash}`} target="_blank" rel="noreferrer">tx ↗</a>}
            </div>
          </div>
        ))}
        {!shown.length && <div className="empty small">journal is empty</div>}
      </div>
    </div>
  );
}
