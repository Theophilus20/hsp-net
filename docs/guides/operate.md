# Run your vault

Your vault, governor and agent registry are owned by your wallet. Every capital or policy action is a transaction you sign; the server never holds your key.

## Get started

1. **Connect your wallet.** A first-time visitor sees only a start screen and a short guided tour (skip it any time; replay it from **Settings → Take the tour**). No other user's data is ever shown.
2. **Create your vault.** Pick a risk profile and click **Create my vault**. One transaction to the `VaultFactory` deploys your three contracts and registers your seven agents → [Vaults & ownership](../concepts/vaults.md).
3. **Fund it.** On testnet click **Get 10,000 test USDC**, then **Deposit**. On mainnet deposit the base asset (USDC/USDT).
4. **Set your rules.** Risk appetite, stop-loss, take-profit and max position → [Trading rules](../concepts/trading-rules.md).
5. **Sign in** (a free message, no gas) to use the server-side switches: autopilot, trading rules, your auditor key, scenarios on your vault.

## My vault panel

| Action | What happens | Notes |
|---|---|---|
| Deposit / Withdraw | `AgentVault.deposit` / `withdraw` | only you can withdraw; agents never can |
| Pause / Resume | `RiskGovernor.pause` / `unpause` | your guardian agent can also pause; only you resume |
| Autopilot | server switch for this vault | off = no new entries; stop-loss/take-profit still protect open positions |
| Use my auditor key | loads your view key into the browser | decrypts your sealed trades locally (Auditor lens) |
| Risk limits | `tightenPolicy` (instant) or `queuePolicy` (timelocked) | stricter applies now, looser waits |
| Your agents | gas and USDC per agent | **Top up agent gas** sends HSK from your wallet |
| Trading rules | appetite, stop-loss, take-profit, max position | saved per vault; open positions show entry, stop and target |

## Red team on your own vault

When you view your own vault, the red-team panel attacks **your** stack with your agents. The pause drill really pauses your governor and leaves it paused; resume it from your panel. Other users cannot launch attacks on your vault, since attacks spend real gas and can move or freeze funds.

## HSP payment approvals

With the real HSP gateway (`HSP_MODE=mcp`) the host's approval gate (`HSP_APPROVAL=human`) holds each agent payment for review before signing and before submission.

## The public demo vault

The host runs one demo vault for visitors. Anyone signed in can run scenarios against it, rate-limited per wallet (`VISITOR_RUNS_PER_HOUR`) and globally (`GLOBAL_RUNS_PER_HOUR`).
