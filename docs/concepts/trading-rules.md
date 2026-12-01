# Trading rules: risk appetite, stop-loss, take-profit

Each vault has **trading rules** that tell its agents how much to risk and when to exit. They sit on top of the vault's on-chain hard limits, which always apply.

| Layer | Set by | Enforced by |
|---|---|---|
| Trading rules (this page) | owner, in **My vault → Trading rules** | the vault's agents |
| Policy (position cap, slippage, risk floor, cooldown, trades/day) | owner, on-chain (`tightenPolicy` / `queuePolicy`) | `RiskGovernor` + `AgentVault` |
| Daily drawdown breaker | owner, on-chain | `AgentVault`: reverts any trade that would breach it |
| ZK policy tree (assets, per-trade caps) | protocol | Groth16 circuit: an oversize trade cannot even be proven |

## Risk appetite → position size

Appetite is a 1-5 scale. Each level fixes how much of NAV a single trade may lose **if its stop-loss is hit**:

| Appetite | Very low | Low | Medium | High | Very high |
|---|---|---|---|---|---|
| Risk per trade | 0.5% | 1% | 1.5% | 2.5% | 4% |

Position size uses classic risk-based sizing:

```
size = (NAV × risk%) ÷ stopLoss%  # tighter stop → larger position, wider stop → smaller
     × (0.5 + 0.5 × signal strength)  # stronger mean-reversion signal → closer to full size
     ÷ max(1, volatility × 200)  # volatile markets shrink positions
     ≤ min(maxPosition%, 90% of on-chain maxPositionBps) × NAV
     ≤ $39,000  # below the $40k per-trade ZK cap
```

Example (Medium, stop 8%, max position 12%) on a $20,000 vault: risk $300 ÷ 8% = $3,750, capped at 12% → **$2,400**.

An LLM, if configured, may only **scale a candidate down**; it can never raise a size computed here.

## Stop-loss and take-profit

The server keeps an average-cost book per vault, rebuilt from the vault's own `SwapExecuted` events (so it survives restarts). On every tick:

- price ≤ entry × (1 − stopLoss%) → **stop-loss** exit
- price ≥ entry × (1 + takeProfit%) → **take-profit** exit

Exits go through the same pipeline as any trade (sealed, ZK-proven, risk-attested, executed under vault limits). The Risk agent does not penalise de-risking sells for "chasing". Each exit is sized under the on-chain position cap, so a large position closes in several steps until it is flat.

| Switch | New entries | Stop-loss / take-profit exits |
|---|---|---|
| Autopilot **on** | yes | yes |
| Autopilot **off** | no | **yes** (open positions stay protected) |
| **Pause** (on-chain) | no | no: nothing moves until the owner resumes |

## Defaults

New vaults start with rules that match the risk profile chosen at creation:

| Profile | On-chain max trade | Appetite | Stop-loss | Take-profit | Max position |
|---|---|---|---|---|---|
| Conservative | 8% | Low | 5% | 10% | 6% |
| Balanced | 15% | Medium | 8% | 15% | 12% |
| Aggressive | 25% | High | 12% | 25% | 20% |

Save new rules from the dashboard or `POST /api/vaults/:vault/strategy` (owner only). They apply from the agents' next decision.
