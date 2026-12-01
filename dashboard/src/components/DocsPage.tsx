import { useEffect, useMemo, useRef, useState } from "react";
import { Marked, type Tokens } from "marked";

// All docs are bundled at build time from the repository's docs/ folder.
const RAW = import.meta.glob("../../../docs/**/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

interface Page { slug: string; title: string; group: string; md: string }

const NAV: Array<{ group: string; pages: Array<{ file: string; slug: string }> }> = [
  { group: "Get started", pages: [{ file: "README", slug: "introduction" }, { file: "quickstart", slug: "quickstart" }] },
  {
    group: "Concepts",
    pages: [
      { file: "concepts/vaults", slug: "concepts/vaults" },
      { file: "concepts/agents", slug: "concepts/agents" },
      { file: "concepts/mandates", slug: "concepts/mandates" },
      { file: "concepts/privacy", slug: "concepts/privacy" },
      { file: "concepts/hsp-payments", slug: "concepts/hsp-payments" },
      { file: "concepts/risk-controls", slug: "concepts/risk-controls" },
      { file: "concepts/trading-rules", slug: "concepts/trading-rules" },
      { file: "concepts/journal", slug: "concepts/journal" },
    ],
  },
  {
    group: "Guides",
    pages: [
      { file: "guides/deploy", slug: "guides/deploy" },
      { file: "guides/operate", slug: "guides/operate" },
      { file: "guides/audit", slug: "guides/audit" },
      { file: "guides/ai-models", slug: "guides/ai-models" },
    ],
  },
  {
    group: "Reference",
    pages: [
      { file: "reference/contracts", slug: "reference/contracts" },
      { file: "reference/api", slug: "reference/api" },
      { file: "reference/configuration", slug: "reference/configuration" },
      { file: "reference/cli", slug: "reference/cli" },
    ],
  },
  { group: "More", pages: [{ file: "security", slug: "security" }, { file: "faq", slug: "faq" }] },
];

const PAGES: Page[] = NAV.flatMap((g) =>
  g.pages.map((p) => {
    const key = Object.keys(RAW).find((k) => k.endsWith(`/docs/${p.file}.md`))!;
    const md = RAW[key] ?? "# Missing page";
    const title = (md.match(/^#\s+(.+)$/m)?.[1] ?? p.slug).trim();
    return { slug: p.slug, title, group: g.group, md };
  }),
);
const FILE_TO_SLUG = new Map(NAV.flatMap((g) => g.pages.map((p) => [p.file, p.slug] as const)));

const decode = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const slugify = (s: string) => s.toLowerCase().replace(/<[^>]+>/g, "").replace(/[`*_]/g, "").replace(/&[a-z]+;/g, "").trim().replace(/[^\w\s-]/g, "").replace(/\s+/g, "-");

/** Resolves a relative markdown link from page `from` to an in-app route. */
function resolveLink(href: string, fromSlug: string): string {
  if (/^(https?:|mailto:|#)/.test(href)) return href;
  const [path, anchor] = href.split("#");
  if (!path.endsWith(".md")) return ""; // a file in the repository, not a docs page — render as plain text
  const fromFile = NAV.flatMap((g) => g.pages).find((p) => p.slug === fromSlug)?.file ?? "";
  const baseParts = fromFile.split("/").slice(0, -1);
  for (const seg of path.replace(/\.md$/, "").split("/")) {
    if (seg === "..") baseParts.pop();
    else if (seg !== ".") baseParts.push(seg);
  }
  const file = baseParts.join("/");
  const slug = FILE_TO_SLUG.get(file) ?? (file === "" ? "introduction" : file);
  return `#/docs/${slug}${anchor ? `::${anchor}` : ""}`;
}

function render(page: Page) {
  const toc: Array<{ id: string; text: string; depth: number }> = [];
  const m = new Marked({ gfm: true });
  m.use({
    renderer: {
      heading({ tokens, depth }: Tokens.Heading) {
        const text = this.parser.parseInline(tokens);
        const id = slugify(decode(text));
        if (depth === 2 || depth === 3) toc.push({ id, text: decode(text), depth });
        if (depth === 1) return `<h1>${text}</h1>`;
        return `<h${depth} id="${id}"><a class="anchor" href="#/docs/${page.slug}::${id}" aria-hidden="true">#</a>${text}</h${depth}>`;
      },
      link({ href, tokens }: Tokens.Link) {
        const text = this.parser.parseInline(tokens);
        const to = resolveLink(href, page.slug);
        if (!to) return `<code>${text}</code>`;
        const ext = /^https?:/.test(to);
        return `<a href="${to}"${ext ? ' target="_blank" rel="noreferrer"' : ""}>${text}${ext ? '<span class="ext">↗</span>' : ""}</a>`;
      },
      code({ text, lang }: Tokens.Code) {
        const esc = text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
        return `<div class="code"><div class="code-head"><span>${lang || "text"}</span><button class="copy" data-copy="${encodeURIComponent(text)}">Copy</button></div><pre><code>${esc}</code></pre></div>`;
      },
      table(token: Tokens.Table) {
        const head = token.header.map((c) => `<th>${this.parser.parseInline(c.tokens)}</th>`).join("");
        const rows = token.rows.map((r) => `<tr>${r.map((c) => `<td>${this.parser.parseInline(c.tokens)}</td>`).join("")}</tr>`).join("");
        return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
      },
    },
  });
  const html = m.parse(page.md) as string;
  return { html, toc };
}

export function DocsPage({ route }: { route: string }) {
  const [slugPart, anchor] = route.replace(/^#\/docs\/?/, "").split("::");
  const page = PAGES.find((p) => p.slug === slugPart) ?? PAGES[0];
  const { html, toc } = useMemo(() => render(page), [page]);
  const [q, setQ] = useState("");
  const [active, setActive] = useState<string>("");
  const body = useRef<HTMLElement>(null);
  const idx = PAGES.indexOf(page);
  const prev = PAGES[idx - 1], next = PAGES[idx + 1];

  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return null;
    return PAGES.map((p) => {
      const i = p.md.toLowerCase().indexOf(s);
      const inTitle = p.title.toLowerCase().includes(s);
      if (i < 0 && !inTitle) return null;
      const snippet = i >= 0 ? p.md.slice(Math.max(0, i - 40), i + 80).replace(/[#`*|>\n]+/g, " ").trim() : "";
      return { p, snippet, score: inTitle ? 0 : 1 };
    }).filter(Boolean).sort((a, b) => a!.score - b!.score) as Array<{ p: Page; snippet: string }>;
  }, [q]);

  // scroll to anchor / top on navigation
  useEffect(() => {
    // wait for the new page to lay out, then jump (instant — page-level smooth scrolling would race)
    const id = window.setTimeout(() => {
      const el = anchor ? document.getElementById(anchor) : null;
      const top = el ? el.getBoundingClientRect().top + window.scrollY - 84 : 0;
      window.scrollTo({ top, behavior: "instant" as ScrollBehavior });
    }, 30);
    document.title = `${page.title} · HSP-Net docs`;
    return () => {
      clearTimeout(id);
      document.title = "HSP-Net · Shielded Agent Economy";
    };
  }, [page, anchor]);

  // scroll-spy for "On this page"
  useEffect(() => {
    const hs = [...(body.current?.querySelectorAll("h2[id], h3[id]") ?? [])];
    const io = new IntersectionObserver((es) => {
      const vis = es.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (vis) setActive(vis.target.id);
    }, { rootMargin: "-90px 0px -65% 0px" });
    hs.forEach((h) => io.observe(h));
    return () => io.disconnect();
  }, [html]);

  // copy buttons on code blocks
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const on = (e: MouseEvent) => {
      const b = (e.target as HTMLElement).closest("button.copy") as HTMLButtonElement | null;
      if (!b) return;
      navigator.clipboard?.writeText(decodeURIComponent(b.dataset.copy ?? ""));
      b.textContent = "Copied";
      setTimeout(() => (b.textContent = "Copy"), 1200);
    };
    el.addEventListener("click", on);
    return () => el.removeEventListener("click", on);
  }, [html]);

  return (
    <div className="docs">
      <aside className="docs-nav" aria-label="Documentation">
        <div className="docs-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search docs" aria-label="Search docs" />
        </div>
        {results ? (
          <div className="docs-results">
            {results.length === 0 && <p className="muted">No results for “{q}”.</p>}
            {results.map(({ p, snippet }) => (
              <a key={p.slug} href={`#/docs/${p.slug}`} onClick={() => setQ("")}>
                <b>{p.title}</b>
                <span className="muted">{p.group}</span>
                {snippet && <span className="snippet">…{snippet}…</span>}
              </a>
            ))}
          </div>
        ) : (
          NAV.map((g) => (
            <div key={g.group} className="docs-group">
              <div className="docs-group-title">{g.group}</div>
              {g.pages.map((p) => {
                const pg = PAGES.find((x) => x.slug === p.slug)!;
                return <a key={p.slug} href={`#/docs/${p.slug}`} className={pg === page ? "on" : ""} aria-current={pg === page ? "page" : undefined}>{pg.title}</a>;
              })}
            </div>
          ))
        )}
      </aside>

      <div className="docs-mobile-nav">
        <select value={page.slug} onChange={(e) => (location.hash = `#/docs/${e.target.value}`)} aria-label="Choose a page">
          {NAV.map((g) => (
            <optgroup key={g.group} label={g.group}>
              {g.pages.map((p) => <option key={p.slug} value={p.slug}>{PAGES.find((x) => x.slug === p.slug)!.title}</option>)}
            </optgroup>
          ))}
        </select>
      </div>

      <article className="docs-body">
        <div className="docs-crumb">{page.group}</div>
        <div ref={body as React.RefObject<HTMLDivElement>} className="md" dangerouslySetInnerHTML={{ __html: html }} />
        <nav className="docs-pager" aria-label="Pagination">
          {prev ? <a href={`#/docs/${prev.slug}`}><span>Previous</span><b>← {prev.title}</b></a> : <span />}
          {next ? <a className="next" href={`#/docs/${next.slug}`}><span>Next</span><b>{next.title} →</b></a> : <span />}
        </nav>
      </article>

      <aside className="docs-toc" aria-label="On this page">
        {toc.length > 0 && <div className="docs-group-title">On this page</div>}
        {toc.map((h) => (
          <a key={h.id} href={`#/docs/${page.slug}::${h.id}`} className={`d${h.depth} ${active === h.id ? "on" : ""}`}>{h.text}</a>
        ))}
      </aside>
    </div>
  );
}
