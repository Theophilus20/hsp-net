import { useEffect, useRef, useState } from "react";
import type { Lens } from "../store";

const GLYPHS = "0123456789abcdef";

/** Deterministic pseudo-ciphertext from a hash — what an observer actually has. */
export function cipherOf(seed = "0x", len = 14) {
  const h = (seed.replace(/^0x/, "") || "9f3a1c7e5b2d8a04").repeat(4);
  return h.slice(0, len);
}

export function Lock({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden className="lock">
      <rect x="2" y="5.2" width="8" height="5.8" rx="1.2" fill="currentColor" />
      <path d="M4 5.2V3.9a2 2 0 0 1 4 0v1.3" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/**
 * Lens-aware value. Public lens: shows the ciphertext an observer has.
 * Auditor lens: "decrypts" in place with a short scramble so the switch is legible.
 */
export function Sealed({ lens, value, seed, len = 14, reveal = false }: { lens: Lens; value?: string; seed?: string; len?: number; reveal?: boolean }) {
  const open = reveal || lens === "auditor";
  if (!open) {
    return (
      <span className="sealed" title="sealed — only a commitment is on-chain">
        <Lock />
        <span className="sealed-cipher">{cipherOf(seed, len)}</span>
      </span>
    );
  }
  if (value === undefined) return <span className="sealed pending"><Lock /> decrypting…</span>;
  return <Decrypt text={value} seed={seed} animate={!reveal} />;
}

function Decrypt({ text, seed, animate }: { text: string; seed?: string; animate: boolean }) {
  const [out, setOut] = useState(animate ? cipherOf(seed, text.length) : text);
  const raf = useRef(0);
  useEffect(() => {
    if (!animate) {
      setOut(text);
      return;
    }
    const t0 = performance.now();
    const D = 420;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / D);
      const n = Math.floor(p * text.length);
      let s = text.slice(0, n);
      for (let i = n; i < text.length; i++) s += text[i] === " " ? " " : GLYPHS[(Math.random() * 16) | 0];
      setOut(s);
      if (p < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [text, animate]);
  return <span className="plain">{out}</span>;
}
