/**
 * Private agent-to-agent payments over HSP.
 *
 *  - Payee privacy : every payment goes to a fresh ERC-5564 stealth address of the recipient;
 *                    the announcement is relayed by the gateway relayer, so neither payer nor
 *                    payee identity appears on-chain next to the payment.
 *  - Payer privacy : agents spend from stealth "notes" they previously received. Because HSP
 *                    settles with EIP-3009 authorizations (payer signs, gateway broadcasts and
 *                    advances gas), a stealth address never needs native gas — so it never has to
 *                    be linked to a funded identity wallet.
 *  - Guardrails    : per-agent daily budget, quote-expiry retry (code 30043), balance check
 *                    before signing, idempotent polling, and a human-approval gate (default when
 *                    talking to the real HSP gateway, as the HSP guide requires).
 */
import { randomUUID } from "node:crypto";
import {
  encodeAbiParameters, keccak256, parseUnits, formatUnits, getAddress,
  type Address, type Hex, type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { abi, eventsChunked, type Wallet } from "../chain.js";
import type { Bus, AgentRole, PaymentReceipt } from "../bus.js";
import {
  generateStealthAddress, checkStealthAddress, computeStealthKey, encodeMetadata, decodeMetadata, parseMetaAddress, SCHEME_ID,
  type StealthKeys,
} from "../crypto/stealth.js";
import type { HspClient, HspToken, CartMandate } from "./types.js";
import { TERMINAL_OK, TERMINAL_FAIL } from "./types.js";

export interface StealthNote {
  address: Address;
  privateKey: Hex;
  ephemeralPubKey: Hex;
  mandateId: Hex;
  balance: bigint;
  discoveredAt: number;
}

/** A recipient-side stealth wallet: scans announcements with the view key, holds spendable notes. */
export class StealthWallet {
  readonly notes = new Map<string, StealthNote>();
  private spendPub: Uint8Array;
  private lastBlock = 0n;
  earnedRaw = 0n;

  /** never scan before the deployment block (public chains have millions of blocks) */
  startFrom(block: bigint) {
    if (this.lastBlock < block) this.lastBlock = block;
  }

  constructor(readonly role: AgentRole, readonly keys: StealthKeys) {
    this.spendPub = parseMetaAddress(keys.metaAddress).spendPub;
  }

  /** Scans ERC-5564 announcements since the last scan. View-tag filtering skips ~99.6% of entries cheaply. */
  async scan(pc: PublicClient, announcer: Address, token: Address): Promise<StealthNote[]> {
    const head = await pc.getBlockNumber();
    if (head < this.lastBlock) return [];
    const logs = await eventsChunked(pc, { address: announcer, abi: abi("StealthAnnouncer"), eventName: "Announcement" }, this.lastBlock, head);
    this.lastBlock = head + 1n;
    const found: StealthNote[] = [];
    for (const l of logs as unknown as Array<{ args: { schemeId: bigint; stealthAddress: Address; ephemeralPubKey: Hex; metadata: Hex } }>) {
      if (l.args.schemeId !== SCHEME_ID || !l.args.metadata || l.args.metadata.length < 4) continue;
      const { viewTag, mandateId } = decodeMetadata(l.args.metadata);
      const addr = checkStealthAddress(l.args.ephemeralPubKey, this.keys.viewingKey, this.spendPub, viewTag);
      if (!addr || getAddress(addr) !== getAddress(l.args.stealthAddress)) continue;
      if (this.notes.has(addr.toLowerCase())) continue;
      const privateKey = computeStealthKey(l.args.ephemeralPubKey, this.keys.viewingKey, this.keys.spendingKey);
      const note: StealthNote = { address: addr, privateKey, ephemeralPubKey: l.args.ephemeralPubKey, mandateId, balance: 0n, discoveredAt: Date.now() };
      this.notes.set(addr.toLowerCase(), note);
      found.push(note);
    }
    await this.refresh(pc, token);
    return found;
  }

  async refresh(pc: PublicClient, token: Address) {
    const notes = [...this.notes.values()];
    const bals = await Promise.all(notes.map((n) => pc.readContract({ address: token, abi: abi("MockERC20"), functionName: "balanceOf", args: [n.address] }) as Promise<bigint>));
    notes.forEach((n, i) => (n.balance = bals[i]));
  }

  pick(amount: bigint): StealthNote | undefined {
    return [...this.notes.values()].filter((n) => n.balance >= amount).sort((a, b) => (a.balance < b.balance ? -1 : 1))[0];
  }

  get balance() {
    return [...this.notes.values()].reduce((s, n) => s + n.balance, 0n);
  }
}

export class ApprovalGate {
  private pending = new Map<string, (ok: boolean) => void>();
  private spentToday = new Map<string, { day: number; usd: number }>();
  constructor(private bus: Bus, public mode: "auto" | "human", private dailyBudgetUsd: number) {}

  checkBudget(role: string, usd: number) {
    const day = Math.floor(Date.now() / 86_400_000);
    const s = this.spentToday.get(role);
    const spent = s && s.day === day ? s.usd : 0;
    if (spent + usd > this.dailyBudgetUsd) throw new Error(`${role} exceeded its daily HSP budget ($${this.dailyBudgetUsd})`);
    this.spentToday.set(role, { day, usd: spent + usd });
  }

  async approve(req: { stage: "sign" | "submit"; payer: Address; payTo: Address; tokenTotalRaw: string; usd: string; memo: string }): Promise<boolean> {
    if (this.mode === "auto") return true;
    const id = randomUUID();
    this.bus.publish("approval.request", { id, ...req });
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      setTimeout(() => this.pending.has(id) && (this.pending.delete(id), resolve(false)), 5 * 60_000);
    });
  }

  resolve(id: string, ok: boolean) {
    const r = this.pending.get(id);
    if (r) {
      this.pending.delete(id);
      r(ok);
    }
  }
}

export interface PayRequest {
  from: AgentRole;
  fromWallet: Wallet; // identity wallet (fallback payer)
  fromStealth?: StealthWallet; // preferred: spend from received stealth notes
  to: AgentRole;
  toMeta: Hex; // recipient stealth meta-address (from AgentRegistry)
  usd: string;
  memo: string;
  mandateId: Hex;
  /** bus of the vault this payment belongs to (tags the event); defaults to the service bus */
  bus?: Bus;
}

export class HspPaymentService {
  private token?: HspToken & { network: string; chainId: number };
  readonly stats = { payments: 0, failed: 0, totalMs: 0, retries: 0 };

  constructor(
    private hsp: HspClient,
    private pc: PublicClient, // client for the network HSP settles on
    private relayer: Wallet, // relays stealth announcements (hides payer & payee)
    private announcer: Address,
    private bus: Bus,
    private gate: ApprovalGate,
    private merchantName: string,
  ) {}

  async settlementToken() {
    if (!this.token) {
      const cfg = await this.hsp.getChainConfig();
      const net = cfg.networks[0];
      const tok = net?.tokens.find((t) => t.symbol.toUpperCase().includes("USD")) ?? net?.tokens[0];
      if (!net || !tok) throw new Error("HSP get_chain_config returned no usable network/token");
      this.token = { ...tok, network: net.network, chainId: net.chain_id };
    }
    return this.token;
  }

  async pay(req: PayRequest): Promise<PaymentReceipt> {
    const t0 = performance.now();
    const token = await this.settlementToken();
    const raw = parseUnits(req.usd, token.decimals);
    this.gate.checkBudget(req.from, Number(req.usd));

    // 1. one-time stealth payee + relayed ERC-5564 announcement
    const stealth = generateStealthAddress(req.toMeta);
    const annHash = await this.relayer.writeContract({
      address: this.announcer, abi: abi("StealthAnnouncer"), functionName: "announce",
      args: [SCHEME_ID, stealth.stealthAddress, stealth.ephemeralPubKey, encodeMetadata(stealth.viewTag, req.mandateId)],
      account: this.relayer.account, chain: this.relayer.chain,
    });

    // 2. choose the payer: a stealth note if possible (unlinkable), else the identity wallet
    const note = this.hsp.mode === "sim" ? req.fromStealth?.pick(raw) : undefined;
    const signer = note ? privateKeyToAccount(note.privateKey) : req.fromWallet.account;
    const payer = signer.address;

    // 3. HSP order with an x402 v2 cart mandate
    const cart: CartMandate = {
      contents: {
        id: `cart_${req.mandateId.slice(2, 14)}_${randomUUID().slice(0, 8)}`,
        cart_expiry: new Date(Date.now() + 15 * 60_000).toISOString(),
        payment_request: {
          method_data: [{
            supported_methods: "https://www.x402.org/",
            data: { x402Version: 2, network: token.network, chain_id: token.chainId, contract_address: token.address, coin: token.symbol },
          }],
          details: {
            id: `details_${randomUUID().slice(0, 8)}`,
            display_items: [{ label: req.memo, amount: { currency: "USD", value: req.usd } }],
            total: { label: "Total", amount: { currency: "USD", value: req.usd } },
          },
        },
      },
    };
    const order = await this.hsp.createOrder({ merchant_name: this.merchantName, pay_to: stealth.stealthAddress, cart_mandate: cart });

    let attempt = 0;
    for (;;) {
      attempt++;
      const prep = await this.hsp.preparePayment({ flow_id: order.flow_id, payer, protocol: token.payment_protocol });
      const total = BigInt(prep.token_total_raw);
      const bal = (await this.pc.readContract({ address: token.address, abi: abi("MockERC20"), functionName: "balanceOf", args: [payer] })) as bigint;
      if (bal < total) throw new Error(`payer ${payer} holds ${formatUnits(bal, token.decimals)} < ${formatUnits(total, token.decimals)} ${token.symbol} — fund it manually`);
      if (!(await this.gate.approve({ stage: "sign", payer, payTo: prep.pay_to, tokenTotalRaw: prep.token_total_raw, usd: req.usd, memo: req.memo }))) {
        throw new Error("payment signature not approved by operator");
      }

      // sign EXACTLY the server-returned EIP-712 payload
      const { EIP712Domain: _drop, ...types } = prep.eip712.types as Record<string, Array<{ name: string; type: string }>>;
      const signature = await signer.signTypedData!({
        domain: prep.eip712.domain, types, primaryType: prep.eip712.primaryType, message: prep.eip712.message,
      } as never);

      try {
        const fin = await this.hsp.finalizePayment({ signature, payment_payload: prep.payment_payload, payment_mandate_contents: prep.payment_mandate_contents, cart_hash: prep.cart_hash });
        if (!(await this.gate.approve({ stage: "submit", payer, payTo: prep.pay_to, tokenTotalRaw: prep.token_total_raw, usd: req.usd, memo: req.memo }))) {
          throw new Error("payment submission not approved by operator");
        }
        await this.hsp.submitPayment(fin.payment_mandate_json);
        break;
      } catch (e) {
        const code = (e as { code?: number }).code;
        if ((code === 30043 || /quote expired|30043/.test(String(e))) && attempt < 3) {
          this.stats.retries++;
          continue; // re-prepare → new eip712 → new signature (never reuse the old one)
        }
        throw e;
      }
    }

    // 4. poll the SAME payment until safe/finalized (never create a duplicate order)
    const pollMs = this.hsp.mode === "sim" ? 250 : 15_000;
    const deadline = Date.now() + 10 * 60_000;
    let q = await this.hsp.queryPayment({ flow_id: order.flow_id, expected_merchant_name: this.merchantName });
    while (!TERMINAL_OK.has(q.status) && !TERMINAL_FAIL.has(q.status) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, pollMs));
      q = await this.hsp.queryPayment({ flow_id: order.flow_id, expected_merchant_name: this.merchantName });
    }
    await this.pc.waitForTransactionReceipt({ hash: annHash });
    if (TERMINAL_FAIL.has(q.status)) {
      this.stats.failed++;
      throw new Error(`HSP payment failed: ${q.payment.status_reason ?? "unknown"}`);
    }
    if (note) note.balance -= raw;

    const txHash = (q.payment.tx_signature || "") as Hex | "";
    const receipt: PaymentReceipt = {
      flowId: order.flow_id,
      paymentRequestId: order.payment_request_id,
      txHash,
      status: TERMINAL_OK.has(q.status) ? q.status : "pending-confirmation",
      payTo: stealth.stealthAddress,
      payer,
      usd: req.usd,
      tokenTotalRaw: raw.toString(),
      receiptHash: receiptHash(order.payment_request_id, txHash),
      ephemeralPubKey: stealth.ephemeralPubKey,
      viewTag: stealth.viewTag,
    };
    this.stats.payments++;
    this.stats.totalMs += performance.now() - t0;
    (req.bus ?? this.bus).publish("payment.update", { ...receipt, from: req.from, to: req.to, memo: req.memo, mandateId: req.mandateId, ts: Date.now() });
    return receipt;
  }

  /** Recipient-side verification: was THIS payment made to one of MY stealth addresses, and is it final? */
  async verifyReceivedBy(receipt: PaymentReceipt, wallet: StealthWallet): Promise<boolean> {
    if (!receipt.ephemeralPubKey) return false;
    const mine = checkStealthAddress(receipt.ephemeralPubKey, wallet.keys.viewingKey, parseMetaAddress(wallet.keys.metaAddress).spendPub, receipt.viewTag);
    if (!mine || getAddress(mine) !== getAddress(receipt.payTo)) return false;
    const q = await this.hsp.queryPayment({ flow_id: receipt.flowId, expected_merchant_name: this.merchantName });
    return TERMINAL_OK.has(q.status) && q.attribution_verified && getAddress(q.payment.to_pay_address!) === getAddress(receipt.payTo)
      && receiptHash(receipt.paymentRequestId, (q.payment.tx_signature || "") as Hex | "") === receipt.receiptHash;
  }
}

export function receiptHash(paymentRequestId: string, txHash: Hex | ""): Hex {
  return keccak256(encodeAbiParameters([{ type: "string" }, { type: "bytes32" }], [paymentRequestId, (txHash || `0x${"0".repeat(64)}`) as Hex]));
}
