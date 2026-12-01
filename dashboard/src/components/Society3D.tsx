import { useEffect, useMemo, useRef, useState } from "react";
import type { RawEvent, State } from "../store";
import { useSettings } from "../lib/settings";
import type { Labels, Role } from "../three/SocietyScene";


export function Society3D({ s, onEvent, network }: { s: State; onEvent: (fn: (e: RawEvent) => void) => () => void; network: string }) {
  const host = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<import("../three/SocietyScene").SocietyScene | null>(null);
  const { resolvedTheme, motion, t } = useSettings();
  const [failed, setFailed] = useState(false);
  const [compact, setCompact] = useState(() => typeof window !== "undefined" && window.innerWidth < 600);
  const labels: Labels = useMemo(() => ({
    names: { treasury: t("roleTreasury"), signal: t("roleSignal"), risk: t("roleRisk"), execution: t("roleExecution"), settlement: t("roleSettlement"), governor: "RiskGovernor", vault: "AgentVault" },
    subs: { treasury: t("subTreasury"), signal: t("subSignal"), risk: t("subRisk"), execution: t("subExecution"), settlement: t("subSettlement"), governor: t("subGovernor"), vault: t("subVault") },
    offchain: t("offchain").toUpperCase(),
    onchain: `${t("onchain").toUpperCase()} · ${network}`,
    journal: t("journal").toUpperCase(),
  }), [t, network]);
  const nets = useMemo(() => {
    const out: Partial<Record<Role, number>> = {};
    for (const r of ["treasury", "signal", "risk", "execution", "settlement"] as Role[]) {
      const e = s.economy[r];
      out[r] = e ? e.earnedUsd - e.paidUsd : 0;
    }
    return out;
  }, [s.economy]);

  // mount (three.js is code-split so the rest of the dashboard paints first)
  useEffect(() => {
    let disposed = false;
    let ro: ResizeObserver | undefined, io: IntersectionObserver | undefined;
    import("../three/SocietyScene").then(({ SocietyScene }) => {
      if (disposed || !host.current) return;
      try {
        const sc = new SocietyScene(host.current, labels, resolvedTheme, motion === "reduced", compact);
        sceneRef.current = sc;
        sc.setLabels(labels, nets);
        ro = new ResizeObserver(() => {
          sc.resize();
          const c = (host.current?.clientWidth ?? 800) < 560;
          if (c !== compact) setCompact(c); // crossing the breakpoint rebuilds the scene layout
        });
        ro.observe(host.current);
        io = new IntersectionObserver(([e]) => sc.setVisible(e.isIntersecting), { threshold: 0.01 });
        io.observe(host.current);
      } catch {
        setFailed(true); // no WebGL
      }
    });
    return () => {
      disposed = true;
      ro?.disconnect();
      io?.disconnect();
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact]);
  // re-sync data after a rebuild
  useEffect(() => {
    const id = setTimeout(() => {
      sceneRef.current?.setLabels(labels, nets);
      sceneRef.current?.setJournal(s.journal.map((j) => j.kind));
    }, 400);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compact]);

  useEffect(() => sceneRef.current?.setTheme(resolvedTheme), [resolvedTheme]);
  useEffect(() => sceneRef.current?.setReduced(motion === "reduced"), [motion]);
  useEffect(() => sceneRef.current?.setLabels(labels, nets), [labels]);
  useEffect(() => sceneRef.current?.setNets(nets), [nets]);
  useEffect(() => sceneRef.current?.setJournal(s.journal.map((j) => j.kind)), [s.journal]);

  // live events → packets & pulses
  useEffect(() => onEvent((ev) => {
    const sc = sceneRef.current;
    if (!sc) return;
    const d = ev.data;
    if (ev.type === "payment.update") {
      sc.packet(`${d.from}>${d.to}`, d.from as Role, `$${d.usd}`);
      sc.pulse(d.from);
      setTimeout(() => sceneRef.current?.pulse(d.to), 1400);
    } else if (ev.type === "zk.proof") {
      sc.pulse("signal", !d.ok);
    } else if (ev.type === "mandate.update") {
      switch (d.stage) {
        case "proposed": sc.packet("signal>governor", "signal", "commit + proof"); setTimeout(() => sceneRef.current?.pulse("governor"), 1200); break;
        case "approved": sc.packet("risk>governor", "risk", "approve"); setTimeout(() => sceneRef.current?.pulse("governor"), 1200); break;
        case "rejected": sc.packet("risk>governor", "bad", "reject"); sc.pulse("risk", true); break;
        case "executed": sc.packet("execution>vault", "execution", "reveal + swap"); setTimeout(() => { sceneRef.current?.pulse("vault"); sceneRef.current?.packet("vault>governor", "neutral"); }, 1200); break;
        case "settled": sc.packet("settlement>governor", "settlement", "settle"); setTimeout(() => sceneRef.current?.pulse("governor"), 1200); break;
        case "failed": if (/vault/i.test(d.note ?? "")) sc.packet("execution>vault", "bad", "refused"); break;
      }
    }
  }), [onEvent]);

  return (
    <div className="society3d" ref={host}>
      {failed && <div className="society-fallback">{t("societySub")}</div>}
    </div>
  );
}
