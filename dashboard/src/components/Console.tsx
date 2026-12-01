import { useState } from "react";
import { useSettings } from "../lib/settings";
import type { LogLine } from "../store";
import { AGENT_COLOR } from "../lib/colors";
import { roleLabel } from "../lib/i18n";

const FILTERS = ["all", "signal", "risk", "execution", "settlement", "system"] as const;

export function Console({ logs }: { logs: LogLine[] }) {
  const { t } = useSettings();
  const [f, setF] = useState<(typeof FILTERS)[number]>("all");
  const rows = logs.filter((l) => f === "all" || l.role === f || (f === "system" && ["system", "guardian", "treasury"].includes(l.role)));
  return (
    <div className="console">
      <div className="filters" role="tablist">
        {FILTERS.map((x) => (
          <button key={x} role="tab" aria-selected={f === x} className={f === x ? "on" : ""} onClick={() => setF(x)}>
            {x !== "all" && <span className="swatch" style={{ background: AGENT_COLOR[x] }} />}{roleLabel(t, x)}
          </button>
        ))}
      </div>
      {t("logsNote") && <div className="console-note">{t("logsNote")}</div>}
      <div className="lines">
        {rows.slice(0, 160).map((l, i) => (
          <div key={`${l.ts}-${i}`} className={`line ${l.level}`}>
            <span className="mono t">{new Date(l.ts).toLocaleTimeString([], { hour12: false })}</span>
            <span className="who" style={{ color: AGENT_COLOR[l.role] ?? "var(--ink-2)" }}>{roleLabel(t, l.role)}</span>
            <span className="msg">{l.msg}</span>
          </div>
        ))}
        {!rows.length && <div className="empty small">{t("quiet")}</div>}
      </div>
    </div>
  );
}
