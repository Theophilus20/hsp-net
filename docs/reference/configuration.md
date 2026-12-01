# Configuration

All settings are environment variables, read from `.env` at the repository root (see `.env.example`).

## Network

| Variable | Default | Description |
|---|---|---|
| `NETWORK` | `local` | `local`, `hskTestnet`, `hskMainnet`. The `--network` flag overrides it |
| `RPC_URL` | official RPCs | override the RPC (disables automatic fallback) |
| `DEPLOYER_PRIVATE_KEY` | n/a | required on public networks; deploys contracts and funds agent gas |
| `AGENT_SEED` | dev seed | agent keys are derived from it; keep it secret and identical across restarts |
| `PORT` | `8787` | HTTP / WebSocket port |

## AI models

| Variable | Description |
|---|---|
| `OPENROUTER_API_KEY` | OpenRouter key; without it agents use quant models only |
| `OPENROUTER_MODEL` | model for both agents |
| `OPENROUTER_SIGNAL_MODEL` / `OPENROUTER_RISK_MODEL` | per-agent override |

## HSP

| Variable | Default | Description |
|---|---|---|
| `HSP_MODE` | `sim` | `sim` (local gateway) or `mcp` (HSP Agentic Payment MCP server) |
| `HSP_MCP_URL` | `https://mcp-qa.hashkeymerchant.com/` | MCP endpoint |
| `HSP_MERCHANT_NAME` | `HSP-Net` | team name used for attribution |
| `HSP_APPROVAL` | `auto` (sim) / `human` (mcp) | operator approval before signing and submitting |
| `HSP_PAYMENT_RPC` | n/a | RPC of the network HSP settles on (balance checks) |

## Economics

| Variable | Default | Description |
|---|---|---|
| `FEE_RISK_EVAL` | `0.50` | Signal → Risk fee (USD) |
| `FEE_SETTLEMENT` | `0.25` | Execution → Settlement fee (USD) |
| `BOUNTY_SIGNAL` | `1.00` | treasury → Signal per settled trade (USD) |
| `AGENT_DAILY_BUDGET_USD` | `25` | per-agent HSP spending cap per day |

## Runtime

| Variable | Default | Description |
|---|---|---|
| `AUTO_TRADE` | `1` | Signal agent trades continuously |
| `TICK_MS` | `4000` | market / decision loop interval |
| `NOISE_TRADER` | `1` | background order flow on the sandbox market |
| `COOLDOWN_SECONDS` | `5` | default policy cooldown at deployment |
| `VISITOR_RUNS_PER_HOUR` | `6` | scenario runs per non-operator wallet per hour |
| `GLOBAL_RUNS_PER_HOUR` | `60` | scenario runs per hour across all non-operators |
| `REQUIRE_AUTH` | n/a | `1` requires sign-in on a local chain |
| `DEMO_AUDITOR_KEY` | enabled off-mainnet | `0` disables the demo auditor key on test networks |

## Market

| Variable | Description |
|---|---|
| `HSKSWAP_ROUTER` | router address for real trading; otherwise a sandbox market is deployed |
| `AGENT_GAS_FUND` | HSK sent to each transacting agent at deployment (default 0.008) |
