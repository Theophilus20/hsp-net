/**
 * HTTP + WebSocket API for the dashboard (and for anyone scripting against the system).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, extname, normalize } from "node:path";
import { WebSocketServer } from "ws";
import type { Hex } from "viem";
import type { Society } from "./orchestrator.js";
import { Auth } from "./auth.js";
import { CFG, PATHS } from "./config.js";

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon" };
const big = (_: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

export function startServer(s: Society, port = CFG.port) {
  const ownedBy = (a: string) => [...s.units.values()].filter((u) => !u.t.demo && u.t.owner.toLowerCase() === a.toLowerCase());
  const auth = new Auth(s.ctx.pc, s.ctx.dep.chainId, (a) => ownedBy(a).length > 0);
  // controls are open on a local devnet; any shared network requires a signed-in wallet
  const authRequired = s.network !== "local" || process.env.REQUIRE_AUTH === "1" || process.argv.includes("--require-auth");
  const json = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(JSON.stringify(body, big));
  };
  const readBody = (req: IncomingMessage) => new Promise<Record<string, unknown>>((r) => {
    let d = "";
    req.on("data", (c) => (d += c));
    req.on("end", () => { try { r(d ? JSON.parse(d) : {}); } catch { r({}); } });
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const p = url.pathname;
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET,POST", "access-control-allow-headers": "content-type, authorization" });
        return res.end();
      }
      if (p === "/api/state") {
        const { ctx } = s;
        // privacy: a dashboard only receives the public demo vault + the vaults of the wallet asking
        const owner = url.searchParams.get("owner")?.toLowerCase();
        const visible = [...s.units.values()].filter((u) => u.t.demo || (owner && u.t.owner.toLowerCase() === owner));
        const sel = s.unit(url.searchParams.get("vault"));
        const shown = sel && visible.includes(sel) ? sel : s.demo;
        return json(res, 200, {
          network: s.network,
          chainId: ctx.dep.chainId,
          deployment: ctx.dep,
          agents: Object.fromEntries(Object.entries(ctx.ids).map(([r, i]) => [r, { address: i.address, encPub: `0x${Buffer.from(i.enc.publicKey).toString("hex")}`, stealthMeta: i.stealth.keys.metaAddress, stealthNotes: i.stealth.notes.size }])),
          mandates: shown.tracker.all(),
          journal: s.journal.slice(-200),
          journals: { [shown.t.vault]: shown.journal.slice(-200) },
          vaults: visible.map((u) => u.summary()),
          totals: { vaults: s.units.size, owners: new Set([...s.units.values()].filter((u) => !u.t.demo).map((u) => u.t.owner)).size },
          economy: s.economy,
          stats: s.stats(),
          autoTrade: s.autoTrade,
          hspMode: CFG.hspMode,
          approvalMode: s.gate.mode,
          llm: { enabled: ctx.llm.enabled, signalModel: ctx.models.signal || null, riskModel: ctx.models.risk || null, provider: "openrouter" },
          market: ctx.market.snapshot(),
          policyEntries: ctx.dep.policyEntries,
          auth: { required: authRequired, limits: auth.limits, demoAuditorKey: s.demoAuditorKey() !== null },
          owner: s.demo.t.owner,
          pendingOwner: null,
        });
      }
      if (p === "/api/events") {
        // history replay for the dashboard: drop bulky ciphertext events, keep only recent market ticks
        const all = s.bus.recent(Math.min(1000, Number(url.searchParams.get("n") ?? 400)) * 2).filter((e) => e.type !== "intent.sealed");
        const ticks = all.filter((e) => e.type === "market.tick").slice(-40);
        const rest = all.filter((e) => e.type !== "market.tick");
        const n = Math.min(1000, Number(url.searchParams.get("n") ?? 400));
        return json(res, 200, [...rest.slice(-n), ...ticks].sort((a, b) => a.ts - b.ts));
      }
      if (p === "/api/journal") {
        const u = s.unit(url.searchParams.get("vault")) ?? s.demo;
        return json(res, 200, { vault: u.t.vault, entries: u.journal, verification: s.verifyJournal(u) });
      }
      if (p === "/api/vaults") {
        const owner = url.searchParams.get("owner")?.toLowerCase();
        return json(res, 200, [...s.units.values()].filter((u) => u.t.demo || (owner && u.t.owner.toLowerCase() === owner)).map((u) => u.summary()));
      }
      // the agent set the server would run for an owner's next vault — public keys only
      if (p === "/api/provision") {
        const owner = url.searchParams.get("owner");
        if (!owner || !/^0x[0-9a-fA-F]{40}$/.test(owner)) return json(res, 400, { error: "owner address required" });
        return json(res, 200, await s.provision(owner as Hex));
      }
      const vaultRoute = /^\/api\/vaults\/(0x[0-9a-fA-F]{40})(\/[a-z-]+)?$/.exec(p);
      if (vaultRoute && !vaultRoute[2]) {
        const u = s.unit(vaultRoute[1]);
        if (!u) return json(res, 404, { error: "unknown vault" });
        return json(res, 200, { ...u.summary(), funds: u.hosted ? await s.agentFunds(u) : null, journal: u.journal.slice(-200), verification: s.verifyJournal(u) });
      }
      if (p.startsWith("/api/sealed/")) return json(res, 200, s.sealed(decodeURIComponent(p.split("/").pop()!)));

      // ── wallet sign-in ──
      if (p === "/api/auth/challenge" && req.method === "POST") {
        const b = await readBody(req);
        return json(res, 200, auth.challenge(String(b.address)));
      }
      if (p === "/api/auth/verify" && req.method === "POST") {
        const b = await readBody(req);
        try {
          return json(res, 200, await auth.verify(String(b.address), b.signature as Hex));
        } catch (e) {
          return json(res, 401, { error: (e as Error).message });
        }
      }
      const sess = auth.session(req.headers.authorization);
      if (p === "/api/auth/me") {
        return json(res, 200, sess ? { address: sess.address, role: sess.role, remaining: auth.remaining(sess.address), limits: auth.limits, vaults: ownedBy(sess.address).map((u) => u.t.vault) } : { address: null });
      }

      // ── controls ──
      const needSession = () => {
        if (!authRequired) return { address: "0x0000000000000000000000000000000000000000", role: "operator", exp: Infinity } as const;
        if (!sess) throw Object.assign(new Error("connect and sign in with a wallet first"), { status: 401 });
        return sess;
      };
      /** The signed-in wallet must own THIS vault — owners control only their own stack. */
      const needOwner = (vault: string) => {
        const x = needSession();
        const u = s.unit(vault);
        if (!u) throw Object.assign(new Error("unknown vault"), { status: 404 });
        if (authRequired && u.t.owner.toLowerCase() !== x.address.toLowerCase()) throw Object.assign(new Error("only this vault's owner can do this"), { status: 403 });
        return u;
      };
      if (p.startsWith("/api/scenario/") && req.method === "POST") {
        const who = needSession();
        const name = p.split("/").pop()!;
        const b = await readBody(req);
        // scenarios run on the caller's OWN vault when they name it, otherwise on the public demo vault
        const u = b.vault ? needOwner(String(b.vault)) : s.demo;
        let remaining: number = Infinity;
        if (authRequired && sess) remaining = auth.consumeRun(sess, u.t.demo);
        void s.scenario(name, u.t.vault);
        return json(res, 202, { accepted: name, vault: u.t.vault, by: who.address, remaining: Number.isFinite(remaining) ? remaining : null });
      }
      if (vaultRoute?.[2] === "/autopilot" && req.method === "POST") {
        const u = needOwner(vaultRoute[1]);
        const b = await readBody(req);
        u.autopilot = Boolean(b.on);
        return json(res, 200, { vault: u.t.vault, autopilot: u.autopilot });
      }
      if (vaultRoute?.[2] === "/strategy" && req.method === "POST") {
        const u = needOwner(vaultRoute[1]);
        return json(res, 200, { vault: u.t.vault, strategy: s.saveStrategy(u, await readBody(req)) });
      }
      if (vaultRoute?.[2] === "/auditor-key") {
        // a vault's auditor view key belongs to its owner — on every network, including mainnet
        const u = needOwner(vaultRoute[1]);
        return json(res, 200, { vault: u.t.vault, key: u.auditorKey(), warning: "this key decrypts every sealed intent, risk reason and decision log of your vault — keep it private" });
      }
      if (p === "/api/autotrade" && req.method === "POST") {
        // demo vault autopilot: server operator only (local devnet), users switch their own vaults
        if (authRequired) throw Object.assign(new Error("the demo vault's autopilot is set by the host (AUTO_TRADE); use your own vault's autopilot switch"), { status: 403 });
        const b = await readBody(req);
        s.autoTrade = Boolean(b.on);
        return json(res, 200, { autoTrade: s.autoTrade });
      }
      if (p.startsWith("/api/approve/") && req.method === "POST") {
        if (authRequired) throw Object.assign(new Error("payment approvals are handled by the host's approval gate"), { status: 403 });
        const b = await readBody(req);
        s.gate.resolve(p.split("/").pop()!, Boolean(b.ok));
        return json(res, 200, { ok: true });
      }
      if (p === "/api/auditor/demo-key") {
        if (authRequired) needSession();
        const k = s.demoAuditorKey();
        return k ? json(res, 200, { key: k, warning: "demo network only — on mainnet the auditor key never leaves the auditor" }) : json(res, 403, { error: "no demo auditor key on this network" });
      }
      // static dashboard
      const file = normalize(resolve(PATHS.dashboard, "." + (p === "/" ? "/index.html" : p)));
      // hashed assets are immutable; the HTML entry must always be revalidated so a reload picks up new builds
      const cache = (f: string) => (/[\\/]assets[\\/]/.test(f) ? "public, max-age=31536000, immutable" : "no-cache");
      if (file.startsWith(PATHS.dashboard) && existsSync(file) && statSync(file).isFile()) {
        res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": cache(file) });
        return res.end(readFileSync(file));
      }
      if (existsSync(resolve(PATHS.dashboard, "index.html")) && !p.startsWith("/api")) {
        res.writeHead(200, { "content-type": "text/html", "cache-control": "no-cache" });
        return res.end(readFileSync(resolve(PATHS.dashboard, "index.html")));
      }
      json(res, 404, { error: "not found", hint: "build the dashboard (npm run build in dashboard/) or use the Vite dev server" });
    } catch (e) {
      json(res, (e as { status?: number }).status ?? 500, { error: (e as Error).message });
    }
  });

  const wss = new WebSocketServer({ server, path: "/ws" });
  s.bus.on("*", (ev) => {
    const msg = JSON.stringify(ev, big);
    for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
  });
  wss.on("connection", (ws) => ws.send(JSON.stringify({ type: "hello", ts: Date.now(), data: { network: s.network } })));

  server.listen(port, () => console.log(`▶ HSP-Net API + dashboard on http://localhost:${port}`));
  return server;
}
