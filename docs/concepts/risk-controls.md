# Risk controls

Risk in HSP-Net is enforced in layers. Each layer is independent, so compromising one agent, or the AI model, is never enough to move capital outside the rules.

| Layer | Enforced by | Can be bypassed by an LLM? |
|---|---|---|
| Policy tree (assets, per-asset caps) | ZK circuit + `RiskGovernor` | no: an out-of-policy proof cannot exist |
| Independent evaluation | Risk agent (quant + optional AI veto) | no: the AI can only lower the score |
| Vault limits | `AgentVault` | no: contract code |
| Circuit breakers | guardian pause, drawdown breaker | no |

## Policy

The `RiskPolicy` struct packs into a single storage slot:

| Field | Default | Meaning |
|---|---|---|
| `maxPositionBps` | 1500 (15%) | max trade notional as a share of NAV |
| `maxDailyDrawdownBps` | 800 (8%) | NAV may not fall more than this below the day's opening NAV |
| `maxSlippageBps` | 100 (1%) | `minAmountOut` must be within this of the live quote |
| `minRiskScore` | 6000 | approvals below this score are treated as rejections |
| `maxTradesPerDay` | 200 | trade frequency limit |
| `cooldownSeconds` | 5 | minimum time between trades |
| `maxMandateTTL` | 1800 | maximum mandate lifetime in seconds |

### Asymmetric timelock

- `tightenPolicy`: any change that is stricter on every field applies **immediately**.
- `queuePolicy` → `activateQueuedPolicy`: anything looser, or a new policy root, waits for the timelock (24 hours on public networks).

A stolen owner key cannot widen limits instantly; safety improvements never wait.

## Vault limits

`AgentVault.executeSwap` succeeds only if all nine hold:

1. the mandate is approved by the governor;
2. the reveal opens the approved commitment (single use);
3. the caller is the mandate's designated executor;
4. the router is allowlisted;
5. every token in the path is tracked by the vault;
6. trade value ≤ `maxPositionBps` × NAV (valued on-chain);
7. `minAmountOut` ≥ live quote × (1 − `maxSlippageBps`);
8. trade count and cooldown limits hold;
9. post-trade NAV ≥ day-open NAV × (1 − `maxDailyDrawdownBps`).

Approvals are exact and reset to zero within the same transaction. Only the owner can withdraw.

## Circuit breakers

- **Pause**: the guardian or owner can pause instantly; only the owner can resume.
- **Drawdown breaker**: trades that would breach the daily floor revert.
- **Stale mandates**: a mandate the vault refuses is cancelled by its proposer.

## Attacks the system is designed to stop

| Attack | Stopped by |
|---|---|
| Oversized or off-list trade | ZK gate (no proof exists) |
| Prompt injection in the trade thesis | Risk agent (pattern + model detection, forced rejection) |
| Reckless size or slippage | Risk quant score below the floor; vault slippage floor |
| Executor changes the trade at reveal | `RevealMismatch` in `RiskGovernor` |
| Replay of a leaked proof | `mandateBind` (nonce + proposer) |
| Market moves after approval | live-quote slippage floor; limit price; auto-cancel |
| Flash crash | drawdown breaker |
