import { useEffect, useRef, useState } from "react";
import { useSettings } from "../lib/settings";

/** Flat "Quorum Seal" — favicon, footer and the no-WebGL fallback share this geometry. */
export function LogoFlat({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="logo-flat">
      <path d="M16 3.2 27.1 9.6v12.8L16 28.8 4.9 22.4V9.6z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
      <g strokeWidth="1.3" opacity=".75">
        <line x1="16" y1="16" x2="10.6" y2="10.6" stroke="var(--series-1)" />
        <line x1="16" y1="16" x2="21.4" y2="10.6" stroke="var(--series-2)" />
        <line x1="16" y1="16" x2="21.4" y2="21.4" stroke="var(--series-3)" />
        <line x1="16" y1="16" x2="10.6" y2="21.4" stroke="var(--series-4)" />
      </g>
      <rect x="13.2" y="13.2" width="5.6" height="5.6" rx=".8" fill="var(--bg-1)" stroke="currentColor" strokeWidth="1.6" />
      <rect x="8.9" y="8.9" width="3.4" height="3.4" rx=".5" fill="var(--series-1)" />
      <rect x="19.7" y="8.9" width="3.4" height="3.4" rx=".5" fill="var(--series-2)" />
      <rect x="19.7" y="19.7" width="3.4" height="3.4" rx=".5" fill="var(--series-3)" />
      <rect x="8.9" y="19.7" width="3.4" height="3.4" rx=".5" fill="var(--series-4)" />
    </svg>
  );
}

/** Live three.js mark. Falls back to the flat mark when WebGL is unavailable. */
export function Logo3D({ size = 36 }: { size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const mark = useRef<import("../three/LogoMark").LogoMark | null>(null);
  const { resolvedTheme, motion } = useSettings();
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    let dead = false;
    import("../three/LogoMark").then(({ LogoMark }) => {
      if (dead || !ref.current) return;
      try {
        mark.current = new LogoMark(ref.current, size, resolvedTheme, motion !== "reduced");
      } catch {
        setFallback(true);
      }
    });
    return () => {
      dead = true;
      mark.current?.dispose();
      mark.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, motion]);
  useEffect(() => mark.current?.setTheme(resolvedTheme), [resolvedTheme]);

  if (fallback) return <LogoFlat size={size} />;
  return (
    <canvas
      ref={ref}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className="logo3d"
      aria-label="HSP-Net"
      role="img"
      onMouseEnter={() => mark.current?.setHover(true)}
      onMouseLeave={() => mark.current?.setHover(false)}
    />
  );
}
