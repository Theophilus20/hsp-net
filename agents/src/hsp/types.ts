/**
 * HSP Agentic Payment — the 8-tool surface exposed by the HSP MCP server
 * (https://mcp-qa.hashkeymerchant.com/, config key `hsp-agentic-payment`).
 *
 * Two implementations share this interface:
 *   - McpHspClient  : talks to the real HSP MCP server over Streamable HTTP
 *   - SimHspGateway : a local, protocol-faithful gateway (x402 v2 cart mandates, EIP-3009
 *                     TransferWithAuthorization, server-side JWT payment mandates, gateway
 *                     broadcast, status lifecycle) for offline development and demos.
 *
 * Shapes follow the HSP Agentic Payment guide. The real server's live schemas are the
 * authority: McpHspClient passes server-returned objects through unchanged.
 */
import type { Address, Hex } from "viem";

export interface HspToken {
  symbol: string;
  address: Address;
  decimals: number;
  payment_protocol: "eip3009" | "permit2";
}

export interface HspNetwork {
  network: string;
  chain_id: number;
  tokens: HspToken[];
}

export interface HspChainConfig {
  networks: HspNetwork[];
}

export interface CartMandate {
  contents: {
    id: string;
    cart_expiry: string; // RFC3339
    payment_request: {
      method_data: Array<{
        supported_methods: "https://www.x402.org/";
        data: {
          x402Version: 2;
          network: string;
          chain_id: number;
          contract_address: Address;
          coin: string;
          pay_to?: Address;
        };
      }>;
      details: {
        id: string;
        display_items: Array<{ label: string; amount: { currency: "USD"; value: string } }>;
        total: { label: string; amount: { currency: "USD"; value: string } };
      };
    };
  };
}

export interface CreateOrderArgs {
  merchant_name: string;
  pay_to: Address;
  cart_mandate: CartMandate;
}

export interface CreateOrderResult {
  flow_id: string;
  payment_request_id: string;
  payment_url: string;
}

export interface Eip712Payload {
  domain: Record<string, unknown>;
  types: Record<string, Array<{ name: string; type: string }>>;
  primaryType: "TransferWithAuthorization" | "PermitTransferFrom";
  message: Record<string, unknown>;
}

export interface PreparePaymentResult {
  eip712: Eip712Payload;
  cart_hash: string;
  token_total_raw: string;
  quote_expires_at: string;
  pay_to: Address;
  payer: Address;
  payment_request_id: string;
  payment_payload: unknown;
  payment_mandate_contents: unknown;
  gas_fee_advanced?: boolean;
}

export interface FinalizePaymentArgs {
  signature: Hex;
  payment_payload: unknown;
  payment_mandate_contents: unknown;
  cart_hash: string;
}

export type HspPaymentStatus =
  | "payment-submitted"
  | "payment-verified"
  | "payment-processing"
  | "payment-included"
  | "payment-timeout"
  | "payment-safe"
  | "payment-finalized"
  | "payment-failed";

export interface QueryPaymentResult {
  status: HspPaymentStatus | string;
  attribution_verified: boolean;
  payment: {
    network?: string;
    to_pay_address?: Address;
    payer_address?: Address;
    tx_signature?: Hex | "";
    status_reason?: string;
    token_total_raw?: string;
  };
}

export interface HspClient {
  readonly mode: "sim" | "mcp";
  getChainConfig(): Promise<HspChainConfig>;
  createOrder(args: CreateOrderArgs): Promise<CreateOrderResult>;
  getOrder(flowId: string): Promise<unknown>;
  estimateFee(args: Record<string, unknown>): Promise<unknown>;
  preparePayment(args: { flow_id: string; payer: Address; protocol: "eip3009" | "permit2" }): Promise<PreparePaymentResult>;
  finalizePayment(args: FinalizePaymentArgs): Promise<{ payment_mandate_json: unknown }>;
  submitPayment(paymentMandateJson: unknown): Promise<{ status: string; [k: string]: unknown }>;
  queryPayment(args: { flow_id?: string; payment_request_id?: string; expected_merchant_name: string }): Promise<QueryPaymentResult>;
  close?(): Promise<void>;
}

export const TERMINAL_OK: ReadonlySet<string> = new Set(["payment-safe", "payment-finalized"]);
export const TERMINAL_FAIL: ReadonlySet<string> = new Set(["payment-failed"]);
