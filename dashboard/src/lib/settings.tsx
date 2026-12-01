import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { translator, type Lang, type T } from "./i18n";
import { ViewKey, viewKeyStore } from "./crypto";

export type ThemePref = "system" | "dark" | "light";
export type Motion = "full" | "reduced";

interface Settings {
  theme: ThemePref;
  resolvedTheme: "dark" | "light";
  setTheme: (t: ThemePref) => void;
  lang: Lang;
  setLang: (l: Lang) => void;
  motion: Motion;
  setMotion: (m: Motion) => void;
  t: T;
  viewKey: ViewKey | null;
  setViewKey: (hex: string | null) => void;
}

const Ctx = createContext<Settings | null>(null);
const LS = "hspnet.settings";

function initialLang(): Lang {
  const n = navigator.language.toLowerCase();
  if (n.startsWith("ko")) return "ko";
  if (n.startsWith("zh")) return "zh";
  if (n.startsWith("ja")) return "ja";
  return "en";
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(LS) ?? "{}") as Partial<{ theme: ThemePref; lang: Lang; motion: Motion }>;
    } catch {
      return {};
    }
  })();
  const [theme, setTheme] = useState<ThemePref>(saved.theme ?? "system");
  const [lang, setLang] = useState<Lang>(saved.lang ?? initialLang());
  const prefersReduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [motion, setMotion] = useState<Motion>(saved.motion ?? (prefersReduced ? "reduced" : "full"));
  const [sysDark, setSysDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const [viewKey, setVK] = useState<ViewKey | null>(() => viewKeyStore.load());

  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = (e: MediaQueryListEvent) => setSysDark(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const resolvedTheme = theme === "system" ? (sysDark ? "dark" : "light") : theme;
  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.lang = lang;
    document.documentElement.dataset.motion = motion;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", resolvedTheme === "dark" ? "#0f0f0c" : "#f7f6f2");
    localStorage.setItem(LS, JSON.stringify({ theme, lang, motion }));
  }, [theme, resolvedTheme, lang, motion]);

  const value = useMemo<Settings>(() => ({
    theme, resolvedTheme, setTheme, lang, setLang, motion, setMotion, t: translator(lang), viewKey,
    setViewKey: (hex) => {
      if (!hex) {
        viewKeyStore.clear();
        setVK(null);
      } else setVK(viewKeyStore.save(hex));
    },
  }), [theme, resolvedTheme, lang, motion, viewKey]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSettings() {
  const c = useContext(Ctx);
  if (!c) throw new Error("SettingsProvider missing");
  return c;
}
