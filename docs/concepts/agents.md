# Agents

HSP-Net splits a trading desk into four agents with separate keys, separate permissions, and a price for every service they provide to each other. No agent can both propose and approve a trade, and none can move capital on its own.

## Roles

| Agent | Responsibility | Earns | Pays | Can never |
|---|---|---|---|---|
| **Signal** | finds opportunities, seals intents, generates ZK proofs, proposes mandates | strategy bounty from the operator treasury | Risk evaluation fee | trade outside the policy, or choose looser slippage than allowed |
| **Risk** | independent evaluation; signs approvals | evaluation fee | n/a | approve unpaid work, approve a trade other than the one committed, or let an AI raise a score |
| **Execution** | reveals and executes approved mandates | n/a | Settlement fee | change the trade at reveal, or touch capital outside `executeSwap` |
| **Settlement** | verifies execution, anchors receipts and the encrypted decision log | settlement fee | n/a | settle an execution that didn't happen on-chain |

Two supporting identities: the **operator treasury** (pays strategy bounties) and the **guardian** (may pause the system instantly).

## Identity

Each agent has an EVM key and two privacy key pairs derived from it with domain separation:

- **X25519 encryption key**: sealed envelopes are addressed to it.
- **ERC-5564 stealth meta-address** (`spendPub‖viewPub`): payments to the agent go to one-time addresses derived from it.

All three are registered in `AgentRegistry` together with the agent's role. Roles are one-per-address and set only by the owner; agents can rotate their privacy keys but never their role.

## Reputation

`RiskGovernor` updates on-chain counters in the registry: a settled mandate credits the proposer, evaluator and executor; a rejection debits the proposer.

## Decision models

### Signal

Mean reversion on the TWAP z-score with volatility-scaled sizing: buy below −1.4σ, take profit above +1.4σ (only for held assets). Candidates are generated deterministically from on-chain pool reserves.

### Risk

Penalty-based score from 0 to 10,000:

| Factor | Penalised when |
|---|---|
| Size vs NAV | above 60% of the position cap |
| Price impact | above 1% of pool depth (hard reject above 5%) |
| Realised volatility | EWMA above 0.8% per tick |
| Daily drawdown | more than half of today's budget used |
| Concentration | post-trade asset weight above 35% |
| Momentum chasing | buying into (or selling against) a move beyond 1.5σ |
| Slippage tolerance | wider than policy |

A mandate is approved only if no hard flag fires and the score is at least the policy floor (`minRiskScore`, default 6,000).

### AI (optional)

With an OpenRouter model configured, the Signal agent's model may only **choose among** quant candidates and **scale size down**; the Risk agent's model reviews the trade thesis as **untrusted input** and its score is combined as `min(quant, AI)`. An injection attempt detected by pattern or by the model subtracts 5,000 and forces rejection. AI can only make the system more conservative. → [AI models](../guides/ai-models.md)

## Economy

| Payment | From → to | Default |
|---|---|---|
| Evaluation fee | Signal → Risk | $0.50 |
| Settlement fee | Execution → Settlement | $0.25 |
| Strategy bounty | Treasury → Signal | $1.00 per settled trade |

All payments settle through [HSP](hsp-payments.md) to fresh stealth addresses. Amounts are configurable ([Configuration](../reference/configuration.md)).
