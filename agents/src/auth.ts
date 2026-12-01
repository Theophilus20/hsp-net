/**
 * Wallet sign-in for the public dashboard (EIP-191 personal_sign — free, no gas, no approvals).
 *
 *   visitor   — any signed-in wallet without a vault: may run red-team scenarios on the public demo
 *               vault (rate-limited per wallet + globally)
 *   operator  — a wallet that owns at least one vault (read live from the VaultFactory). It controls
 *               ITS OWN vaults only: autopilot switch, scenarios on its own stack, its auditor view key.
 *
 * Capital actions (deposit / withdraw / pause / policy) never go through this server: owners sign
 * those transactions directly in their wallet against their own contracts.
 */
import { randomBytes } from "node:crypto";
import { getAddress, verifyMessage, type Address, type Hex, type PublicClient } from "viem";

export type Role = "visitor" | "operator";
interface Session { address: Address; role: Role; exp: number }

const NONCE_TTL = 5 * 60_000;
const SESSION_TTL = 12 * 60 * 60_000;

export class Auth {
  private nonces = new Map<string, { nonce: string; message: string; exp: number }>();
  private sessions = new Map<string, Session>();
  private runs = new Map<string, number[]>(); // address → scenario timestamps
  private globalRuns: number[] = [];
  constructor(
    private pc: PublicClient,
    private chainId: number,
    private ownsVault: (a: Address) => boolean,
    readonly limits = { perWalletPerHour: Number(process.env.VISITOR_RUNS_PER_HOUR || 6), globalPerHour: Number(process.env.GLOBAL_RUNS_PER_HOUR || 60) },
  ) {}

  /** Role is computed live, so creating a vault upgrades a session without signing in again. */
  roleOf(address: Address): Role {
    return this.ownsVault(address) ? "operator" : "visitor";
  }

  challenge(address: string) {
    const a = getAddress(address);
    const nonce = randomBytes(16).toString("hex");
    const message = [
      "HSP-Net · sign in",
      "",
      `Address: ${a}`,
      `Chain ID: ${this.chainId}`,
      `Nonce: ${nonce}`,
      `Issued: ${new Date().toISOString()}`,
      "",
      "This signature is free. It sends no transaction and grants no access to your funds.",
    ].join("\n");
    this.nonces.set(a, { nonce, message, exp: Date.now() + NONCE_TTL });
    return { message };
  }

  async verify(address: string, signature: Hex) {
    const a = getAddress(address);
    const c = this.nonces.get(a);
    if (!c || c.exp < Date.now()) throw new Error("sign-in challenge expired — request a new one");
    this.nonces.delete(a); // single use
    // publicClient.verifyMessage handles EOAs AND smart-contract wallets (ERC-1271 / ERC-6492)
    const ok = await this.pc.verifyMessage({ address: a, message: c.message, signature }).catch(() => verifyMessage({ address: a, message: c.message, signature }));
    if (!ok) throw new Error("signature does not match address");
    const role = this.roleOf(a);
    const token = randomBytes(24).toString("hex");
    this.sessions.set(token, { address: a, role, exp: Date.now() + SESSION_TTL });
    return { token, address: a, role, limits: this.limits, remaining: this.remaining(a) };
  }

  session(authHeader?: string): Session | null {
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : undefined;
    const s = token ? this.sessions.get(token) : undefined;
    if (!s) return null;
    if (s.exp < Date.now()) {
      this.sessions.delete(token!);
      return null;
    }
    s.role = this.roleOf(s.address);
    return s;
  }

  /** Scenario runs left this hour on the shared demo vault (own vaults are not rate-limited). */
  remaining(address: Address) {
    const hourAgo = Date.now() - 3_600_000;
    const mine = (this.runs.get(address) ?? []).filter((t) => t > hourAgo);
    return Math.max(0, this.limits.perWalletPerHour - mine.length);
  }

  /** Throws if the wallet (or the whole site) is over its hourly budget on the shared demo vault. */
  consumeRun(s: Session, onDemo: boolean) {
    if (!onDemo) return Infinity; // your own stack, your own agents, your own gas
    const hourAgo = Date.now() - 3_600_000;
    this.globalRuns = this.globalRuns.filter((t) => t > hourAgo);
    if (this.globalRuns.length >= this.limits.globalPerHour) throw Object.assign(new Error("the public demo hit its hourly gas budget — try again later"), { status: 429 });
    const mine = (this.runs.get(s.address) ?? []).filter((t) => t > hourAgo);
    if (mine.length >= this.limits.perWalletPerHour) throw Object.assign(new Error(`limit reached: ${this.limits.perWalletPerHour} runs per wallet per hour`), { status: 429 });
    mine.push(Date.now());
    this.runs.set(s.address, mine);
    this.globalRuns.push(Date.now());
    return this.remaining(s.address);
  }
}
