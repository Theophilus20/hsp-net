/**
 * SimHspGateway — a local, protocol-faithful stand-in for the HSP Gateway.
 *
 * It reproduces the documented flow so the whole agent economy runs offline and on testnets
 * where HSP QA is not reachable (HSP requires IP allowlisting):
 *
 *   create_order(cart_mandate x402 v2) → prepare_payment (locks a 5-minute quote, returns
 *   EIP-712 TransferWithAuthorization) → wallet signs → finalize_payment (server inserts the
 *   signature, computes payment_hash, issues an HS256 JWT payment mandate) → submit_payment
 *   (gateway relayer broadcasts transferWithAuthorization and advances the gas fee) →
 *   query_payment (submitted → included → safe → finalized).
 *
 * Settlement is REAL on-chain value transfer on MockUSDC3009 — only the gateway is simulated.
 */
import { createHmac, randomUUID } from "node:crypto";
import {
  keccak256, toBytes, type Address, type Hex, type PublicClient, type WalletClient, type Account, type Chain, type Transport,
  parseUnits, hashTypedData, recoverTypedDataAddress, getAddress,
} from "viem";
import type {
  HspClient, HspChainConfig, CreateOrderArgs, CreateOrderResult, PreparePaymentResult, FinalizePaymentArgs, QueryPaymentResult,
} from "./types.js";

const USDC_3009_ABI = [
  {
    type: "function", name: "transferWithAuthorization", stateMutability: "nonpayable", outputs: [],
    inputs: [
      { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      { name: "signature", type: "bytes" },
    ],
  },
] as const;

interface Order {
  flow_id: string;
  payment_request_id: string;
  merchant_name: string;
  pay_to: Address;
  usd: string;
  created: number;
  payer?: Address;
  quote?: { raw: bigint; expires: number; nonce: Hex; validBefore: bigint };
  cart_hash?: string;
  tx?: Hex;
  status: string;
  status_reason?: string;
  includedAt?: number;
}

export interface SimGatewayOpts {
  publicClient: PublicClient;
  relayer: WalletClient<Transport, Chain, Account>;
  usdc: Address;
  networkName?: string;
  secret?: string;
  /** ms after inclusion to report payment-safe / payment-finalized */
  safeAfterMs?: number;
  finalAfterMs?: number;
}

export class SimHspGateway implements HspClient {
  readonly mode = "sim" as const;
  private orders = new Map<string, Order>();
  private byRequestId = new Map<string, string>();
  private readonly secret: string;

  constructor(private o: SimGatewayOpts) {
    this.secret = o.secret ?? randomUUID();
  }

  private get chainId() {
    return this.o.relayer.chain.id;
  }
  private get network() {
    return this.o.networkName ?? `eip155:${this.chainId}`;
  }

  async getChainConfig(): Promise<HspChainConfig> {
    return {
      networks: [
        {
          network: this.network,
          chain_id: this.chainId,
          tokens: [{ symbol: "USDC", address: this.o.usdc, decimals: 6, payment_protocol: "eip3009" }],
        },
      ],
    };
  }

  async createOrder(a: CreateOrderArgs): Promise<CreateOrderResult> {
    const c = a.cart_mandate?.contents;
    if (!a.merchant_name) throw new Error("merchant_name required");
    if (!/^0x[0-9a-fA-F]{40}$/.test(a.pay_to)) throw new Error("pay_to must be a 42-char EVM address");
    if (!c?.id || !c.cart_expiry || !c.payment_request?.method_data?.length || !c.payment_request.details) {
      throw new Error("cart_mandate missing contents.id / cart_expiry / payment_request");
    }
    for (const m of c.payment_request.method_data) {
      if (m.supported_methods !== "https://www.x402.org/") throw new Error("supported_methods must be https://www.x402.org/");
      if (m.data.x402Version !== 2) throw new Error("x402Version must be 2");
      if (getAddress(m.data.contract_address) !== getAddress(this.o.usdc)) throw new Error("unsupported token contract");
    }
    const total = c.payment_request.details.total.amount;
    if (total.currency !== "USD") throw new Error("amount.currency must be USD");
    if (Date.parse(c.cart_expiry) < Date.now()) throw new Error("cart expired");

    const flow_id = `flow_${randomUUID()}`;
    const payment_request_id = `pr_${randomUUID()}`;
    this.orders.set(flow_id, {
      flow_id, payment_request_id, merchant_name: a.merchant_name, pay_to: getAddress(a.pay_to), usd: total.value,
      created: Date.now(), status: "order-created",
    });
    this.byRequestId.set(payment_request_id, flow_id);
    return { flow_id, payment_request_id, payment_url: `hsp-sim://pay/${payment_request_id}` };
  }

  async getOrder(flowId: string) {
    const o = this.orders.get(flowId);
    if (!o) throw new Error("unknown flow_id");
    return { ...o, quote: undefined, gas_fee_advanced: true };
  }

  async estimateFee() {
    return { gas_fee_advanced: true, gas_fee: "0", note: "simulated gateway advances network fees" };
  }

  async preparePayment(a: { flow_id: string; payer: Address; protocol: "eip3009" | "permit2" }): Promise<PreparePaymentResult> {
    const o = this.orders.get(a.flow_id);
    if (!o) throw new Error("unknown flow_id");
    if (a.protocol !== "eip3009") throw new Error("sim gateway token uses eip3009");
    const raw = parseUnits(o.usd, 6); // gas_fee_advanced=true → fee not added to authorization
    // validity window is anchored to CHAIN time: block timestamps can run ahead of wall-clock time
    // (dev nodes mine many blocks per second; L2 sequencers drift), which would make a wall-clock
    // `validBefore` already expired on-chain.
    const chainNow = (await this.o.publicClient.getBlock()).timestamp;
    const validBefore = chainNow + 300n;
    const nonce = keccak256(toBytes(`${o.flow_id}:${randomUUID()}`));
    o.payer = getAddress(a.payer);
    o.quote = { raw, expires: Date.now() + 300_000, nonce, validBefore };
    o.status = "quote-locked";

    const eip712 = {
      domain: { name: "USD Coin", version: "2", chainId: this.chainId, verifyingContract: this.o.usdc },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization" as const,
      message: { from: o.payer, to: o.pay_to, value: raw.toString(), validAfter: "0", validBefore: validBefore.toString(), nonce },
    };
    const cart_hash = keccak256(toBytes(JSON.stringify({ f: o.flow_id, p: o.pay_to, v: o.usd }))).slice(2);
    o.cart_hash = cart_hash;
    return {
      eip712,
      cart_hash,
      token_total_raw: raw.toString(),
      quote_expires_at: new Date(o.quote.expires).toISOString(),
      pay_to: o.pay_to,
      payer: o.payer,
      payment_request_id: o.payment_request_id,
      payment_payload: { x402Version: 2, scheme: "exact", network: this.network, payload: { signature: "", authorization: eip712.message } },
      payment_mandate_contents: { flow_id: o.flow_id, payment_request_id: o.payment_request_id, merchant_name: o.merchant_name },
      gas_fee_advanced: true,
    };
  }

  async finalizePayment(a: FinalizePaymentArgs) {
    const contents = a.payment_mandate_contents as { flow_id: string; payment_request_id: string };
    const o = this.orders.get(contents.flow_id);
    if (!o || !o.quote || !o.payer) throw new Error("prepare_payment first");
    if (Date.now() > o.quote.expires) throw Object.assign(new Error("quote expired"), { code: 30043 });
    if (a.cart_hash !== o.cart_hash) throw new Error("cart_hash mismatch");
    const payload = structuredClone(a.payment_payload) as { payload: { signature: string; authorization: Record<string, string> } };
    // verify the wallet signed exactly the locked authorization
    const auth = payload.payload.authorization;
    const typed = {
      domain: { name: "USD Coin", version: "2", chainId: this.chainId, verifyingContract: this.o.usdc },
      types: {
        TransferWithAuthorization: [
          { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "TransferWithAuthorization" as const,
      message: {
        from: auth.from as Address, to: auth.to as Address, value: BigInt(auth.value), validAfter: BigInt(auth.validAfter),
        validBefore: BigInt(auth.validBefore), nonce: auth.nonce as Hex,
      },
    };
    const signer = await recoverTypedDataAddress({ ...typed, signature: a.signature });
    if (getAddress(signer) !== o.payer) throw new Error("signature does not match payer");
    payload.payload.signature = a.signature;
    const payment_hash = hashTypedData(typed);
    const jwt = this.jwt({ iss: "hsp-sim", sub: o.payment_request_id, flow_id: o.flow_id, payment_hash, iat: Math.floor(Date.now() / 1000) });
    return { payment_mandate_json: { jwt, payment_payload: payload, payment_hash, flow_id: o.flow_id } };
  }

  async submitPayment(pm: unknown) {
    const m = pm as { jwt: string; payment_payload: { payload: { signature: Hex; authorization: Record<string, string> } }; flow_id: string };
    this.verifyJwt(m.jwt);
    const o = this.orders.get(m.flow_id);
    if (!o) throw new Error("unknown flow");
    if (o.tx) return { status: o.status, tx_signature: o.tx }; // idempotent
    const a = m.payment_payload.payload.authorization;
    o.status = "payment-submitted";
    const hash = await this.o.relayer.writeContract({
      address: this.o.usdc, abi: USDC_3009_ABI, functionName: "transferWithAuthorization",
      args: [a.from as Address, a.to as Address, BigInt(a.value), BigInt(a.validAfter), BigInt(a.validBefore), a.nonce as Hex, m.payment_payload.payload.signature],
    });
    o.tx = hash;
    this.o.publicClient.waitForTransactionReceipt({ hash }).then(
      (r) => {
        if (r.status === "success") {
          o.status = "payment-included";
          o.includedAt = Date.now();
        } else {
          o.status = "payment-failed";
          o.status_reason = "transferWithAuthorization reverted";
        }
      },
      (e) => {
        o.status = "payment-failed";
        o.status_reason = String(e?.shortMessage ?? e);
      },
    );
    return { status: "payment-submitted", tx_signature: hash };
  }

  async queryPayment(a: { flow_id?: string; payment_request_id?: string; expected_merchant_name: string }): Promise<QueryPaymentResult> {
    const id = a.flow_id ?? (a.payment_request_id ? this.byRequestId.get(a.payment_request_id) : undefined);
    const o = id ? this.orders.get(id) : undefined;
    if (!o) throw new Error("unknown payment");
    if (o.includedAt && (o.status === "payment-included" || o.status === "payment-safe")) {
      const age = Date.now() - o.includedAt;
      if (age >= (this.o.finalAfterMs ?? 1500)) o.status = "payment-finalized";
      else if (age >= (this.o.safeAfterMs ?? 600)) o.status = "payment-safe";
    }
    return {
      status: o.status,
      attribution_verified: o.merchant_name === a.expected_merchant_name,
      payment: {
        network: this.network, to_pay_address: o.pay_to, payer_address: o.payer, tx_signature: o.tx ?? "",
        status_reason: o.status_reason, token_total_raw: o.quote?.raw.toString(),
      },
    };
  }

  // ── HS256 JWT (server-side payment mandate) ──
  private jwt(claims: Record<string, unknown>) {
    const b64 = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
    const head = b64({ alg: "HS256", typ: "JWT" });
    const body = b64(claims);
    const sig = createHmac("sha256", this.secret).update(`${head}.${body}`).digest("base64url");
    return `${head}.${body}.${sig}`;
  }

  private verifyJwt(token: string) {
    const [h, b, s] = token.split(".");
    const expect = createHmac("sha256", this.secret).update(`${h}.${b}`).digest("base64url");
    if (s !== expect) throw new Error("invalid payment mandate JWT");
  }
}
