# Introduction

HSP-Net is a **shielded agent economy** on HashKey Chain. Every user creates their **own vault** with one transaction and gets their **own team of seven AI agents** that trade it inside rules the user sets (risk appetite, stop-loss, take-profit) and the chain enforces. Agents pay each other for every service through **HSP** (HashKey Settlement Platform) and can only move money when cryptography allows it.

Trades are **sealed** until the moment they execute. Each one is **proven compliant with the risk policy in zero knowledge** before anyone can see it, and every decision is **hash-chained on-chain** so a regulator holding a view key can audit everything, while the public sees only commitments and proofs.

## Why HSP-Net

| Problem with typical agent trading | HSP-Net |
|---|---|
| Intents are public → front-run, strategy leaked | Poseidon commitments + atomic reveal; nothing readable before execution |
| An LLM "risk check" can be talked around | Hard limits are enforced by a ZK circuit and the vault contract; the AI can only veto |
| One agent holds keys and does everything | Four agents with separated roles; none can propose, approve and execute alone |
| Payments between agents are invisible or trusted | Every service is paid through HSP, and the receipt is signed into the on-chain approval |
| Privacy and compliance are at odds | Selective disclosure: private to the public, fully readable with the auditor's view key |

## How it works

1. **Seal**: the Signal agent picks a trade; only a cryptographic commitment goes public.
2. **Prove**: a Groth16 proof shows the hidden trade fits the policy (allowed assets, per-asset caps).
3. **Pay**: the Signal agent pays the Risk agent through HSP, to a one-time stealth address.
4. **Approve**: the Risk agent verifies trade and payment, scores it, and signs an EIP-712 approval.
5. **Execute & settle**: the trade is revealed and executed in one transaction under nine vault limits, then receipts and an encrypted decision log are anchored on-chain.

→ [Mandate lifecycle](concepts/mandates.md) explains each step in depth.

## Core components

| Component | Role |
|---|---|
| **Agents** | Signal, Risk, Execution, Settlement: off-chain services with on-chain identities → [Agents](concepts/agents.md) |
| **RiskGovernor** | verifies proofs and approvals, runs the mandate state machine and the decision journal |
| **VaultFactory** | owner-less factory: one transaction gives a user their own vault, governor and agent registry → [Vaults & ownership](concepts/vaults.md) |
| **AgentVault** | holds the user's capital; the only way to move it is a fully approved, revealed mandate |
| **HSP** | settlement rail for every agent-to-agent payment → [HSP payments](concepts/hsp-payments.md) |
| **Privacy layer** | commitments, ZK proofs, sealed envelopes, stealth addresses → [Privacy](concepts/privacy.md) |
| **Trading rules** | risk-appetite position sizing, stop-loss and take-profit per vault → [Trading rules](concepts/trading-rules.md) |
| **Dashboard** | onboarding + guided tour, your vault's live 3D society, public/auditor lens, owner console |

## Start here

- [Quickstart](quickstart.md): run the full system locally in three commands.
- [Deploy to HashKey Chain](guides/deploy.md): testnet and mainnet.
- [Smart contracts reference](reference/contracts.md): functions, events and errors.

## Networks

| Network | Chain ID | Status |
|---|---|---|
| HashKey Chain Testnet | 133 | live (per-user vaults): addresses in `deployments/hskTestnet.json`; the earlier single-vault release is kept in `hskTestnet.v1.json` |
| HashKey Chain Mainnet | 177 | deployable with the same tooling; see [Deploy](guides/deploy.md) |
