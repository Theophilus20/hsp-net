/**
 * McpHspClient — connects to the real HSP Agentic Payment MCP server over Streamable HTTP.
 *
 * Prerequisites (from the HSP guide — these are the team's job, never the agent's):
 *   1. HSP Operations has allowlisted this machine's public egress IP.
 *   2. The payer wallet holds the exact token returned by get_chain_config and any
 *      Permit2 approval was done manually.
 *
 * The client never invents arguments: it reads the live input schemas from tools/list and maps
 * our values onto the server's actual property names. Server-returned objects are passed back
 * unchanged (payment_payload, payment_mandate_contents, payment_mandate_json).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Address } from "viem";
import type {
  HspClient, HspChainConfig, CreateOrderArgs, CreateOrderResult, PreparePaymentResult, FinalizePaymentArgs, QueryPaymentResult,
} from "./types.js";

export const REQUIRED_TOOLS = [
  "get_chain_config", "create_order", "get_order", "prepare_payment",
  "finalize_payment", "estimate_fee", "submit_payment", "query_payment",
] as const;

type ToolName = (typeof REQUIRED_TOOLS)[number];
type JsonSchema = { properties?: Record<string, unknown>; required?: string[] };

export class McpHspClient implements HspClient {
  readonly mode = "mcp" as const;
  private client = new Client({ name: "hspnet-agents", version: "1.0.0" });
  private tools = new Map<string, { realName: string; schema: JsonSchema }>();

  private constructor(private url: string) {}

  static async connect(url = "https://mcp-qa.hashkeymerchant.com/"): Promise<McpHspClient> {
    // health check first — fail fast instead of hammering a blocked endpoint
    const health = await fetch(new URL("health", url)).then((r) => r.json()).catch(() => null);
    if (!health || (health as { status?: string }).status !== "ok") {
      throw new Error(`HSP MCP health check failed at ${url}health — is this machine's egress IP allowlisted by HSP?`);
    }
    const c = new McpHspClient(url);
    await c.client.connect(new StreamableHTTPClientTransport(new URL(url)));
    const { tools } = await c.client.listTools();
    for (const t of tools) {
      // client-added prefixes can differ — match on suffix
      const base = REQUIRED_TOOLS.find((r) => t.name === r || t.name.endsWith(`__${r}`) || t.name.endsWith(`.${r}`) || t.name.endsWith(r));
      if (base) c.tools.set(base, { realName: t.name, schema: (t.inputSchema ?? {}) as JsonSchema });
    }
    const missing = REQUIRED_TOOLS.filter((r) => !c.tools.has(r));
    if (missing.length) throw new Error(`HSP MCP server is missing required tools: ${missing.join(", ")}`);
    return c;
  }

  listToolSchemas() {
    return Object.fromEntries([...this.tools].map(([k, v]) => [k, v.schema]));
  }

  /** maps a logical arg name onto the live schema's property name */
  private key(tool: ToolName, ...candidates: string[]): string {
    const props = Object.keys(this.tools.get(tool)?.schema.properties ?? {});
    for (const c of candidates) if (props.includes(c)) return c;
    for (const c of candidates) {
      const hit = props.find((p) => p.toLowerCase().includes(c.toLowerCase()));
      if (hit) return hit;
    }
    return candidates[0];
  }

  private async call<T>(tool: ToolName, args: Record<string, unknown>): Promise<T> {
    const t = this.tools.get(tool)!;
    const res = await this.client.callTool({ name: t.realName, arguments: args });
    if (res.isError) {
      const msg = Array.isArray(res.content) ? res.content.map((c: { text?: string }) => c.text ?? "").join(" ") : "tool error";
      throw new Error(`HSP ${tool} failed: ${msg}`);
    }
    if (res.structuredContent) return res.structuredContent as T;
    const text = Array.isArray(res.content) ? res.content.find((c: { type: string }) => c.type === "text") as { text: string } | undefined : undefined;
    if (!text) return res as unknown as T;
    try {
      return JSON.parse(text.text) as T;
    } catch {
      return { raw: text.text } as unknown as T;
    }
  }

  getChainConfig() {
    return this.call<HspChainConfig>("get_chain_config", {});
  }

  createOrder(a: CreateOrderArgs) {
    return this.call<CreateOrderResult>("create_order", {
      [this.key("create_order", "merchant_name")]: a.merchant_name,
      [this.key("create_order", "pay_to")]: a.pay_to,
      [this.key("create_order", "cart_mandate")]: a.cart_mandate,
    });
  }

  getOrder(flowId: string) {
    return this.call("get_order", { [this.key("get_order", "flow_id")]: flowId });
  }

  estimateFee(args: Record<string, unknown>) {
    return this.call("estimate_fee", args);
  }

  preparePayment(a: { flow_id: string; payer: Address; protocol: "eip3009" | "permit2" }) {
    return this.call<PreparePaymentResult>("prepare_payment", {
      [this.key("prepare_payment", "flow_id")]: a.flow_id,
      [this.key("prepare_payment", "payer", "payer_address", "from")]: a.payer,
      [this.key("prepare_payment", "protocol")]: a.protocol,
    });
  }

  finalizePayment(a: FinalizePaymentArgs) {
    return this.call<{ payment_mandate_json: unknown }>("finalize_payment", {
      [this.key("finalize_payment", "signature")]: a.signature,
      [this.key("finalize_payment", "payment_payload")]: a.payment_payload,
      [this.key("finalize_payment", "payment_mandate_contents")]: a.payment_mandate_contents,
      [this.key("finalize_payment", "cart_hash")]: a.cart_hash,
    });
  }

  submitPayment(paymentMandateJson: unknown) {
    return this.call<{ status: string }>("submit_payment", {
      [this.key("submit_payment", "payment_mandate_json")]: paymentMandateJson,
    });
  }

  queryPayment(a: { flow_id?: string; payment_request_id?: string; expected_merchant_name: string }) {
    const args: Record<string, unknown> = { [this.key("query_payment", "expected_merchant_name")]: a.expected_merchant_name };
    if (a.flow_id) args[this.key("query_payment", "flow_id")] = a.flow_id;
    if (a.payment_request_id) args[this.key("query_payment", "payment_request_id")] = a.payment_request_id;
    return this.call<QueryPaymentResult>("query_payment", args);
  }

  async close() {
    await this.client.close();
  }
}
