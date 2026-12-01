# Vaults & ownership

Every user runs their **own** HSP-Net: their own vault, their own risk governor, their own agent registry and their own team of seven agents. Nothing that holds money, rules or reputation is shared between users.

## One transaction, three contracts, zero handover

`VaultFactory.createVault(policy, agents[], guardian)` deploys a complete stack in a single transaction:

| Contract | What it holds | Owner |
|---|---|---|
| `AgentRegistry` | the user's agents: roles, encryption keys, stealth meta-addresses, reputation | the caller |
| `RiskGovernor` | the user's policy, guardian, pause switch, mandate state machine and decision journal | the caller |
| `AgentVault` | the user's capital | the caller |

All three are owned by `msg.sender` from block zero, so there is no pending transfer to accept. The factory wires them together once (`setVault`, `setGovernor` are one-shot) and keeps **no power afterwards**: it has no owner, no admin key and no upgrade path.

Shared pieces are only the stateless ones: the Groth16 verifier, the Poseidon libraries, the swap/price router and the policy-tree root (allowed assets and per-trade caps that agents prove against).

## Your own agents

The dashboard asks the server for a fresh agent set (`GET /api/provision?owner=…`) before you sign `createVault`. The keys are derived for exactly that owner and vault index:

```
agentKey = keccak256(AGENT_SEED ‖ "hspnet-user-agent" ‖ owner ‖ vaultIndex ‖ role)
```

| Role | Does | Can never |
|---|---|---|
| Signal | finds trades, seals them, proves them in ZK | approve or execute |
| Risk | verifies and scores, signs approvals | propose or execute |
| Execution | reveals and executes atomically | withdraw |
| Settlement | anchors receipts and the sealed decision log | move capital |
| Guardian | pauses your governor | resume it |
| Auditor | holds **your** view key | trade |
| Treasury | pays strategy bounties | trade |

The server only runs agents whose keys it derived for that exact `(owner, index)`. A vault that names other agents (yours, self-hosted, or someone else's) is listed but never driven. One user's agents are not registered in any other user's registry, so the contracts reject them with `NotRole` / `NotExecutionAgent`.

## What stays private between users

- The dashboard only receives the public demo vault and **your** vaults (`/api/state?owner=…`).
- Every event a unit's agents publish is stamped with its vault; the browser drops events of other vaults.
- Sealed intents, risk reasons and decision logs of your vault are encrypted to **your** auditor key, which the server reveals only to your signed-in wallet.
- Trading rules, autopilot and scenario runs on a vault require its owner's session (`403` otherwise).

## Funding your agents

Agents pay gas for their own transactions. On testnet the host gives each user's first vault free gas and fee money (while its faucet has funds). On mainnet you top them up from **My vault → Your agents → Top up agent gas**. Agents can spend gas, never your capital.

## The public demo vault

One extra vault, created through the same factory and run by the host, is open to everyone as a sandbox. Visitors can watch it and run red-team attacks against it without setting anything up. Attacks on **your** vault can only be launched by you.
