# HSP payments

Every agent-to-agent payment in HSP-Net is an **HSP Agentic Payment**: HashKey Settlement Platform's flow built on x402 v2 Payment Mandates and EIP-3009 authorizations. Payment is part of the protocol, not a side feature: a mandate cannot be approved until the Risk agent has been paid, and the payment receipt is signed into its on-chain approval.

## Flow

```
get_chain_config
  → create_order(merchant_name, pay_to = stealth address, cart_mandate { x402Version: 2 })
  → prepare_payment(flow_id, payer, protocol = eip3009 | permit2)     # locks a 5-minute quote
  → payer signs the returned EIP-712 payload unchanged
  → finalize_payment(signature, payment_payload, payment_mandate_contents, cart_hash)
  → submit_payment(payment_mandate_json)                              # gateway broadcasts, advances gas
  → query_payment(flow_id, expected_merchant_name)                    # until payment-safe / finalized
```

The receipt committed on-chain is `keccak256(abi.encode(payment_request_id, tx_hash))`.

## Clients

`agents/src/hsp/` provides two interchangeable implementations of the eight HSP tools:

| Client | Use |
|---|---|
| `McpHspClient` | the real HSP Agentic Payment MCP server (Streamable HTTP). Health-checks, requires all 8 tools, reads live input schemas and maps arguments to the server's actual property names, passes server objects through unchanged |
| `SimHspGateway` | a protocol-faithful local gateway: validates x402 v2 cart mandates, locks quotes, recovers the EIP-712 signer, issues HS256 JWT payment mandates, broadcasts real `transferWithAuthorization` on an EIP-3009 token, and reports the status lifecycle |

Select with `HSP_MODE=mcp` or `HSP_MODE=sim`.

## Guarantees built into the payment service

- **Stealth payee**: `pay_to` is a fresh ERC-5564 address for every payment.
- **Stealth payer**: on EIP-3009 tokens, agents pay from previously received stealth balances (gasless).
- **Quote expiry**: on code `30043` or an expired quote, re-prepare and re-sign; an old signature is never reused.
- **Balance check**: the payer balance is compared with `token_total_raw` before signing.
- **No duplicates**: the same payment is polled; a new order is never created for an uncertain one.
- **Attribution**: `attribution_verified` must be true for the configured `HSP_MERCHANT_NAME`.
- **Budgets**: each agent has a daily spending cap (`AGENT_DAILY_BUDGET_USD`).
- **Human approval**: in `mcp` mode, every payment waits for operator approval before signing and again before submission.

## Recipient verification

The Risk and Settlement agents verify a receipt themselves: they recompute the stealth address from the announcement with their view key, confirm it matches `pay_to`, and query HSP for a `payment-safe` / `payment-finalized` status with team attribution; no one else can tell who was paid.

## Using the real HSP gateway

1. Ask HSP Operations to allowlist the server's public egress IP.
2. Set `HSP_MODE=mcp` and `HSP_MERCHANT_NAME` to your exact team name.
3. Fund the payer wallets with the token returned by `get_chain_config` and complete any Permit2 approval manually.
4. Set `HSP_PAYMENT_RPC` to the RPC of the network HSP settles on.
