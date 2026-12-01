/**
 * Settlement Agent — produces verifiable proof that the whole economic chain happened:
 *   - verifies its own HSP fee (view-key check) and the on-chain execution
 *   - triggers the operator treasury's strategy bounty to the Signal Agent (HSP, stealth payee)
 *   - seals the full decision log (intent, thesis, risk reasons, execution, every HSP receipt)
 *     to the AUDITOR view key, and anchors settlementHash + encryptedLogHash on-chain.
 */
import { encodeAbiParameters, keccak256, type Hex } from "viem";
import { abi } from "../chain.js";
import { seal, envelopeHash, openJson } from "../crypto/envelope.js";
import { log, jsonBig, type Ctx, type MandateTracker } from "./context.js";
import type { Proposal } from "./signal.js";
import type { Verdict } from "./risk.js";
import type { Execution } from "./execution.js";
import { CFG } from "../config.js";

export class SettlementAgent {
  constructor(private ctx: Ctx, private tracker: MandateTracker) {}

  private get me() {
    return this.ctx.ids.settlement;
  }

  async settle(p: Proposal, v: Verdict, x: Execution): Promise<Hex | null> {
    const { ctx } = this;
    try {
      const m = (await ctx.pc.readContract({ address: ctx.target.governor, abi: abi("RiskGovernor"), functionName: "getMandate", args: [p.mandateId] })) as { status: number; executionHash: Hex };
      if (m.status !== 4 || m.executionHash !== x.executionHash) throw new Error("on-chain execution does not match the reported execution");
      if (!(await ctx.pay.verifyReceivedBy(x.feeReceipt, this.me.stealth))) throw new Error("settlement fee not received");
      void this.me.stealth.scan(ctx.pc, ctx.dep.contracts.announcer, ctx.dep.tokens.USDC.address).catch(() => undefined);

      // operator treasury pays the strategy bounty to the Signal Agent (human → agent fee)
      const bounty = await ctx.pay.pay({
        from: "treasury", fromWallet: ctx.ids.treasury.wallet, to: "signal",
        toMeta: ctx.ids.signal.stealth.keys.metaAddress, usd: CFG.bountySignal, memo: "Strategy bounty (settled trade)", mandateId: p.mandateId, bus: ctx.bus,
      });

      // read risk reasons (settlement is a recipient) to include in the auditor log
      const reasonsEnv = ctx.store.get(v.reasonsHash)?.envelope;
      const reasons = reasonsEnv ? openJson<unknown>(reasonsEnv, this.me.enc) : null;
      const receipts = [p.feeReceipt, x.feeReceipt, bounty];
      const decisionLog = {
        mandateId: p.mandateId,
        chainId: ctx.dep.chainId,
        intent: p.intent,
        thesis: p.thesis,
        zk: { provingMs: Math.round(p.provingMs), circuit: "PolicyCompliance(depth=4)", policyRoot: ctx.dep.policyRoot },
        risk: { approve: v.approve, score: v.score, quantScore: v.quantScore, llmScore: v.llmScore, llmModel: v.llmModel, reasonsHash: v.reasonsHash, details: reasons },
        execution: { txHash: x.txHash, amountOut: x.amountOut, navAfter: x.navAfter, executionHash: x.executionHash, gasUsed: x.gasUsed },
        hsp: receipts,
        settledAt: new Date().toISOString(),
      };
      const logEnv = seal("decision-log", jsonBig(decisionLog), [{ id: "auditor", publicKey: ctx.ids.auditor.enc.publicKey }], p.mandateId);
      const encryptedLogHash = envelopeHash(logEnv);
      ctx.store.put(encryptedLogHash, logEnv, { kind: "decision-log", mandateId: p.mandateId });

      const settlementHash = keccak256(encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32[]" }, { type: "bytes32" }],
        [p.mandateId, receipts.map((r) => r.receiptHash), x.txHash],
      ));
      const txHash = await this.me.wallet.writeContract({
        address: ctx.target.governor, abi: abi("RiskGovernor"), functionName: "recordSettlement", args: [p.mandateId, settlementHash, encryptedLogHash],
        account: this.me.wallet.account, chain: this.me.wallet.chain,
      });
      await ctx.pc.waitForTransactionReceipt({ hash: txHash });
      this.tracker.update(p.mandateId, "settled", { txs: { settle: txHash }, logHash: encryptedLogHash });
      log(ctx.bus, "settlement", "success", `settled ${p.mandateId.slice(0, 10)}… · 3 HSP receipts · decision log sealed to auditor (${encryptedLogHash.slice(0, 10)}…)`);
      return txHash;
    } catch (e) {
      this.tracker.update(p.mandateId, "failed", { note: `settlement: ${(e as Error).message}` });
      log(ctx.bus, "settlement", "error", `settlement failed: ${(e as Error).message}`);
      return null;
    }
  }
}
