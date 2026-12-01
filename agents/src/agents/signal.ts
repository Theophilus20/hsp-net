/**
 * Signal Agent — creative, exploratory. Finds opportunities, SEALS the intent, proves it is
 * policy-compliant in zero knowledge, commits it on-chain and pays the Risk Agent through HSP.
 *
 * The LLM (any OpenRouter model) only chooses among quant-generated candidates and sizes within
 * [0.25, 1]× of the quant size; it can never invent tokens, amounts or slippage.
 */
import { parseUnits, formatUnits, decodeEventLog, type Address, type Hex } from "viem";
import { z } from "zod";
import { abi } from "../chain.js";
import { seal, envelopeHash, type SealedEnvelope } from "../crypto/envelope.js";
import { intentCommitment, randomSalt, type Intent } from "../crypto/poseidon.js";
import { log, jsonBig, Mutex, type Ctx, type MandateTracker } from "./context.js";
import type { PaymentReceipt } from "../bus.js";
import { CFG } from "../config.js";
import { sizeUsd } from "./strategy.js";

export interface ProposeOpts {
  sym: string;
  side: "buy" | "sell";
  usd: number;
  slipBps?: number;
  thesis: string;
  scenario?: string;
  /** a protective exit (stop-loss / take-profit): de-risking, never penalised for "chasing" */
  exit?: "stop-loss" | "take-profit";
}

export interface Proposal {
  mandateId: Hex;
  intent: Intent;
  envelope: SealedEnvelope;
  thesisEnvelope: SealedEnvelope;
  sealedIntentHash: Hex;
  feeReceipt: PaymentReceipt;
  thesis: string;
  scenario?: string;
  provingMs: number;
}

const Choice = z.object({
  pick: z.number().int().min(-1).max(10),
  size_multiplier: z.number().min(0).max(1),
  thesis: z.string().max(600),
  confidence: z.number().min(0).max(1),
});
const ChoiceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["pick", "size_multiplier", "thesis", "confidence"],
  properties: {
    pick: { type: "integer", description: "index of the chosen candidate, or -1 for no trade" },
    size_multiplier: { type: "number", description: "0..1 multiplier on the candidate's suggested size" },
    thesis: { type: "string", description: "one-paragraph trade thesis" },
    confidence: { type: "number", description: "0..1" },
  },
};

export class SignalAgent {
  private lock = new Mutex();
  inFlight = 0;

  constructor(private ctx: Ctx, private tracker: MandateTracker) {}

  private get me() {
    return this.ctx.ids.signal;
  }

  /**
   * Quant candidates: mean-reversion on TWAP z-score. Size follows the OWNER's risk appetite:
   * risk budget ÷ stop distance × signal strength × volatility damping, capped by the max position
   * setting and the vault's on-chain cap (see strategy.ts).
   */
  async candidates(navUsd: number, holdings: Record<string, bigint>, capBps = 1500) {
    const out: ProposeOpts[] = [];
    const s = this.ctx.strategy;
    for (const a of this.ctx.market.assets.values()) {
      if (a.history.length < 6) continue;
      const usd = Math.round(sizeUsd(navUsd, s, capBps, Math.abs(a.z) / 3, a.vol));
      if (usd < Math.max(10, navUsd * 0.002)) continue; // dust floor scales with the vault (≥ $10)
      if (a.z < -1.4) {
        out.push({ sym: a.symbol, side: "buy", usd, thesis: `${a.symbol} trades ${a.z.toFixed(2)}σ below its ${a.history.length}-tick TWAP; mean-reversion entry.` });
      } else if (a.z > 1.4 && (holdings[a.symbol] ?? 0n) > 0n) {
        out.push({ sym: a.symbol, side: "sell", usd, thesis: `${a.symbol} trades ${a.z.toFixed(2)}σ above TWAP; take profit into strength.` });
      }
    }
    return out.sort((x, y) => Math.abs(this.ctx.market.assets.get(y.sym)!.z) - Math.abs(this.ctx.market.assets.get(x.sym)!.z));
  }

  async decide(navUsd: number, holdings: Record<string, bigint>, capBps?: number): Promise<ProposeOpts | null> {
    const cands = await this.candidates(navUsd, holdings, capBps);
    if (!cands.length) return null;
    if (!this.ctx.llm.enabled || !this.ctx.models.signal) return cands[0];
    const r = await this.ctx.llm.structured({
      model: this.ctx.models.signal,
      schemaName: "signal_choice",
      jsonSchema: ChoiceSchema,
      validator: Choice,
      temperature: 0.6,
      system:
        "You are the Signal Agent of an autonomous on-chain trading society on HashKey Chain. You may ONLY choose one of the numbered candidate trades or decline (-1). " +
        `Sizes already follow the owner's risk appetite ${this.ctx.strategy.appetite}/5 (stop-loss ${this.ctx.strategy.stopLossPct}%, take-profit ${this.ctx.strategy.takeProfitPct}%) and are capped by code; you may only scale down with size_multiplier. Prefer liquid assets, avoid chasing extreme volatility. Be concise.`,
      user: jsonBig({ navUsd: Math.round(navUsd), market: this.ctx.market.snapshot(), candidates: cands.map((c, i) => ({ i, ...c })) }),
    });
    if (!r) return cands[0];
    if (r.value.pick < 0 || r.value.pick >= cands.length) {
      log(this.ctx.bus, "signal", "info", `model declined all ${cands.length} candidates this tick`);
      return null;
    }
    const c = cands[r.value.pick];
    return { ...c, usd: Math.max(100, Math.round(c.usd * Math.max(0.25, r.value.size_multiplier))), thesis: `${r.value.thesis} [model=${r.model}, conf=${r.value.confidence}]` };
  }

  async buildIntent(o: ProposeOpts): Promise<Intent> {
    const { dep, market } = this.ctx;
    const base = dep.tokens.USDC;
    const asset = dep.tokens[o.sym];
    if (!asset) throw new Error(`unknown asset ${o.sym}`);
    const slip = BigInt(o.slipBps ?? 40); // tight limit: leaves headroom under the 1% on-chain floor if price moves before execution
    let tokenIn: Address, tokenOut: Address, amountIn: bigint;
    if (o.side === "buy") {
      tokenIn = base.address;
      tokenOut = asset.address;
      amountIn = parseUnits(o.usd.toFixed(2), base.decimals);
    } else {
      tokenIn = asset.address;
      tokenOut = base.address;
      const px = market.assets.get(o.sym)!.price;
      amountIn = parseUnits((o.usd / px).toFixed(Math.min(asset.decimals, 8)), asset.decimals);
      const held = (await this.ctx.pc.readContract({ address: asset.address, abi: abi("MockERC20"), functionName: "balanceOf", args: [this.ctx.target.vault] })) as bigint;
      if (amountIn > held) amountIn = held;
    }
    const q = await market.quote(amountIn, [tokenIn, tokenOut]);
    return { tokenIn, tokenOut, amountIn, minAmountOut: (q * (10_000n - slip)) / 10_000n, salt: randomSalt() };
  }

  /** Full proposal pipeline. Returns null if the ZK gate makes the intent unprovable. */
  async propose(o: ProposeOpts, intentOverride?: Intent): Promise<Proposal | null> {
    return this.lock.run(async () => {
      const { ctx } = this;
      const localId = `local-${Date.now().toString(36)}`;
      this.inFlight++;
      try {
        this.tracker.update(localId, "sealing", { note: o.scenario ? `scenario: ${o.scenario}` : `${o.side} signal` });
        const intent = intentOverride ?? (await this.buildIntent(o));
        const commitment = intentCommitment(intent);

        // ── seal: intent → Risk, Execution, Auditor; thesis → Risk, Auditor ──
        const r = ctx.ids;
        const envelope = seal("intent", jsonBig(intent), [
          { id: "risk", publicKey: r.risk.enc.publicKey },
          { id: "execution", publicKey: r.execution.enc.publicKey },
          { id: "auditor", publicKey: r.auditor.enc.publicKey },
        ], commitment.toString());
        const thesisEnvelope = seal("thesis", JSON.stringify({ thesis: o.thesis, side: o.side, sym: o.sym, usd: o.usd }), [
          { id: "risk", publicKey: r.risk.enc.publicKey },
          { id: "auditor", publicKey: r.auditor.enc.publicKey },
        ]);
        const sealedIntentHash = envelopeHash(envelope);
        ctx.store.put(sealedIntentHash, envelope, { kind: "intent" });
        ctx.store.put(envelopeHash(thesisEnvelope), thesisEnvelope, { kind: "thesis" });

        // ── prove ──
        this.tracker.update(localId, "proving", { commitment: commitment.toString(), sealedIntentHash });
        const nonce = (await ctx.pc.readContract({ address: ctx.target.governor, abi: abi("RiskGovernor"), functionName: "nonces", args: [this.me.address] })) as bigint;
        let proof;
        try {
          proof = await ctx.prover.prove(intent, ctx.tree, nonce, this.me.address);
        } catch (e) {
          ctx.bus.publish("zk.proof", { ok: false, provingMs: 0, reason: "witness unsatisfiable — intent violates the policy tree" });
          this.tracker.update(localId, "blocked", { note: "ZK gate: no valid proof exists for this intent (cap / allowlist violated). Nothing was sent on-chain." });
          // public log stays non-revealing: the attempted trade is visible only to the auditor (sealed envelope)
          void e;
          log(ctx.bus, "signal", "warn", "ZK gate: no valid proof exists for this sealed intent, so nothing was sent on-chain");
          return null;
        }
        ctx.bus.publish("zk.proof", { ok: true, provingMs: proof.provingMs, publicSignals: proof.publicSignals.map(String) });

        // ── commit on-chain ──
        // expiry is anchored to CHAIN time (block timestamps can drift from wall-clock on L2s / dev nodes)
        const latest = await ctx.pc.getBlock();
        const livePol = (await ctx.pc.readContract({ address: ctx.target.governor, abi: abi("RiskGovernor"), functionName: "policy" })) as { maxMandateTTL: number };
        const exp = latest.timestamp + BigInt(Math.max(60, Math.min(Number(livePol.maxMandateTTL) - 60, 900)));
        const proposeArgs = [
          { commitment, sealedIntentHash, evaluator: r.risk.address, executor: r.execution.address, evaluationFee: parseUnits(CFG.feeRiskEval, 6), expiry: exp },
          proof.proof,
        ] as const;
        // simulate first: exact revert reason (e.g. SystemPaused) and no gas or nonce wasted
        await ctx.pc.simulateContract({ address: ctx.target.governor, abi: abi("RiskGovernor"), functionName: "proposeMandate", args: proposeArgs, account: this.me.wallet.account });
        const hash = await this.me.wallet.writeContract({
          address: ctx.target.governor, abi: abi("RiskGovernor"), functionName: "proposeMandate", args: proposeArgs,
          account: this.me.wallet.account, chain: this.me.wallet.chain,
        });
        const rc = await ctx.pc.waitForTransactionReceipt({ hash });
        if (rc.status !== "success") throw new Error("proposeMandate reverted");
        let mandateId: Hex | undefined;
        for (const l of rc.logs) {
          try {
            const ev = decodeEventLog({ abi: abi("RiskGovernor"), data: l.data, topics: l.topics }) as unknown as { eventName: string; args: { mandateId: Hex } };
            if (ev.eventName === "MandateProposed") mandateId = ev.args.mandateId;
          } catch { /* other events */ }
        }
        if (!mandateId) throw new Error("MandateProposed event not found");
        this.tracker.rename(localId, mandateId);
        this.tracker.update(mandateId, "proposed", { provingMs: Math.round(proof.provingMs), txs: { propose: hash } });
        log(ctx.bus, "signal", "success", `mandate ${mandateId.slice(0, 10)}… committed (ZK proof ${proof.provingMs.toFixed(0)} ms, gas ${rc.gasUsed})`);

        // ── pay the Risk Agent's evaluation fee through HSP (stealth payee) ──
        this.tracker.update(mandateId, "paying");
        const feeReceipt = await ctx.pay.pay({
          from: "signal", fromWallet: this.me.wallet, fromStealth: this.me.stealth, to: "risk",
          toMeta: r.risk.stealth.keys.metaAddress, usd: CFG.feeRiskEval, memo: "Risk evaluation fee", mandateId, bus: ctx.bus,
        });
        log(ctx.bus, "signal", "info", `paid Risk Agent $${CFG.feeRiskEval} via HSP → stealth ${feeReceipt.payTo.slice(0, 10)}… (${feeReceipt.status})`);
        ctx.bus.publish("intent.sealed", { mandateId, envelope, sealedIntentHash, feeReceipt, thesisEnvelope });
        return { mandateId, intent, envelope, thesisEnvelope, sealedIntentHash, feeReceipt, thesis: o.thesis, scenario: o.scenario, provingMs: proof.provingMs };
      } catch (e) {
        const reason = /SystemPaused|InvalidProof|InvalidExpiry|NotRole|InvalidCommitment/.exec(String((e as Error).message))?.[0];
        const msg = reason ? `RiskGovernor rejected the proposal: ${reason}` : String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).slice(0, 200);
        this.tracker.update(localId, "failed", { note: msg });
        log(ctx.bus, "signal", reason ? "warn" : "error", `proposal failed: ${msg}`);
        return null;
      } finally {
        this.inFlight--;
      }
    });
  }

  /** Withdraws a mandate that can no longer execute (e.g. the market moved past its limit price). */
  async cancel(mandateId: Hex, why: string) {
    const { ctx } = this;
    try {
      const st = (await ctx.pc.readContract({ address: ctx.target.governor, abi: abi("RiskGovernor"), functionName: "getMandate", args: [mandateId] })) as { status: number };
      if (st.status !== 1 && st.status !== 2) return;
      const hash = await this.me.wallet.writeContract({ address: ctx.target.governor, abi: abi("RiskGovernor"), functionName: "cancelMandate", args: [mandateId], account: this.me.wallet.account, chain: this.me.wallet.chain });
      await ctx.pc.waitForTransactionReceipt({ hash });
      this.tracker.update(mandateId, "failed", { txs: { cancel: hash }, note: `cancelled by proposer: ${why}` });
      log(ctx.bus, "signal", "info", `cancelled stale mandate ${mandateId.slice(0, 10)}… (${why})`);
    } catch (e) {
      log(ctx.bus, "signal", "error", `cancel failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }

  fmt(intent: Intent) {
    const m = this.ctx.market;
    const tin = this.ctx.dep.tokens[m.symbolOf(intent.tokenIn)];
    return `${formatUnits(intent.amountIn, tin.decimals)} ${tin.symbol} → ${m.symbolOf(intent.tokenOut)}`;
  }
}
