# HTTP & WebSocket API

The agent server exposes the dashboard's data and controls. Base URL is the dashboard origin (default `http://localhost:8787`). All bodies are JSON.

## Authentication

Read endpoints are public. Control endpoints require a session obtained by signing a free EIP-191 message with a wallet.

```http
POST /api/auth/challenge
{ "address": "0x…" }
→ 200 { "message": "HSP-Net · sign in\n\nAddress: …\nChain ID: 133\nNonce: …" }

POST /api/auth/verify
{ "address": "0x…", "signature": "0x…" }
→ 200 { "token": "…", "address": "0x…", "role": "visitor" | "operator", "remaining": 6, "limits": { … } }
```

Send the token as `Authorization: Bearer <token>`. Challenges are single-use and expire after 5 minutes; sessions last 12 hours. The role is `operator` when the address owns at least one vault (read live, so creating a vault upgrades an existing session). Owners control **only their own** vaults.

On a local chain controls are open unless the server is started with `--require-auth`.

## Read endpoints

| Endpoint | Returns |
|---|---|
| `GET /api/state?owner=0x…&vault=0x…` | network, deployment, stats, market, `vaults` (the demo vault + **only** the vaults owned by `owner`), mandates and journal of the selected `vault`, `totals` |
| `GET /api/vaults?owner=0x…` | vault summaries (same visibility rule): owner, contracts, agents, risk state, strategy, positions with entry/stop/target, autopilot, lowGas |
| `GET /api/vaults/:vault` | one vault: summary + agent balances (`funds`), journal and its verification |
| `GET /api/provision?owner=0x…` | the agent set the server would run for the owner's next vault (public keys only) + risk profiles |
| `GET /api/events?n=400` | recent events (bulky ciphertext events excluded) |
| `GET /api/journal?vault=0x…` | that vault's journal and `verification: { entries, valid, broken[] }` |
| `GET /api/sealed/:mandateId` | ciphertext envelopes `{ intent, riskReasons, decisionLog }`: decrypt client-side |
| `GET /api/auth/me` | current session, or `{ address: null }` |

## Control endpoints

| Endpoint | Role | Effect |
|---|---|---|
| `POST /api/scenario/:name` `{ "vault"?: "0x…" }` | signed-in; `vault` must be yours | runs `trade`, `oversize`, `injection`, `risky`, `rogue-executor`, `pause`, `shock` on your vault, or on the demo vault when omitted (rate-limited) |
| `POST /api/vaults/:vault/autopilot` `{ "on": boolean }` | vault owner | new entries on/off (exits stay armed) |
| `POST /api/vaults/:vault/strategy` `{ appetite, stopLossPct, takeProfitPct, maxPositionPct }` | vault owner | saves trading rules (validated; max position clamped to the on-chain cap) |
| `GET /api/vaults/:vault/auditor-key` | vault owner | that vault's X25519 auditor view key |
| `GET /api/auditor/demo-key` | any signed-in, test networks only | demo auditor key; `403` on mainnet |

## WebSocket

`ws(s)://<origin>/ws` streams every event as `{ "type": string, "ts": number, "data": object }`.

| Type | Data |
|---|---|
| `agent.log` | `{ role, level, msg }` |
| `mandate.update` | mandate view: id, stage, commitment, hashes, score, txs, revealed pair (after execution) |
| `payment.update` | HSP receipt: from, to, usd, payTo (stealth), status, txHash, receiptHash |
| `journal.entry` | `{ index, head, prevHead, mandateId, kind, payloadHash, timestamp, txHash }` |
| `zk.proof` | `{ ok, provingMs }` |
| `risk.state` | NAV, drawdown, trades today, paused, policy, positions |
| `market.tick` | prices, TWAP, volatility, z-scores |
| `economy.update` | earned / paid per role |
| `scenario` | `{ name, phase: "start" | "end", outcome? }` |
| `approval.request` | pending HSP payment awaiting operator approval |

## Errors

| Status | Meaning |
|---|---|
| `401` | not signed in, or challenge expired / signature mismatch |
| `403` | role not allowed, or not available on this network |
| `429` | rate limit reached |
| `500` | unexpected server error (message in `error`) |
