# Mandate lifecycle

A **mandate** is one proposed trade travelling through the system. It moves through an on-chain state machine in `RiskGovernor`, and every transition is appended to the [decision journal](journal.md).

```
Proposed ──▶ Approved ──▶ Executed ──▶ Settled
    │            │
    ▼            ▼
 Rejected    Cancelled / Expired
```

## 1. Seal

The Signal agent builds an intent:

```ts
{ tokenIn, tokenOut, amountIn, minAmountOut, salt }   // salt: 248-bit random
commitment = Poseidon(tokenIn, tokenOut, amountIn, minAmountOut, salt)
```

The plaintext is encrypted into a [sealed envelope](privacy.md#sealed-envelopes) for the Risk agent, the Execution agent and the auditor. The thesis (why the trade) is sealed separately for the Risk agent and the auditor.

## 2. Prove

The Signal agent generates a Groth16 proof that the commitment opens to an intent inside the operator's **policy tree** (allowed assets with per-asset caps), bound to its next nonce. If the intent violates the policy, **no valid proof exists** and nothing is sent. → [ZK policy proof](privacy.md#zero-knowledge-policy-proof)

## 3. Propose

```solidity
RiskGovernor.proposeMandate(ProposeParams p, Groth16Proof proof) returns (bytes32 mandateId)
```

The governor recomputes `mandateBind = Poseidon(nonce, msg.sender)`, verifies the proof against `(commitment, policyRoot, mandateBind)`, and stores the mandate. Calldata contains no tokens, sizes or prices.

## 4. Pay

The Signal agent pays the Risk agent's evaluation fee through HSP to a one-time stealth address. → [HSP payments](hsp-payments.md)

## 5. Evaluate & approve

The Risk agent independently checks:

1. the envelope hash equals the on-chain `sealedIntentHash`;
2. the decrypted intent opens the on-chain commitment (no bait-and-switch);
3. the fee arrived at one of **its** stealth addresses and is `payment-safe` or final;

then scores the trade and signs:

```solidity
RiskAttestation(bytes32 mandateId, uint256 commitment, bool approve, uint16 riskScore,
                bytes32 reasonsHash, bytes32 feeReceiptHash, uint64 deadline)
```

Anyone may relay the signature with `submitRiskAttestation`. EOA (ECDSA) and smart-account (ERC-1271) evaluators are both supported. A score below `minRiskScore` is a rejection even if `approve = true`.

## 6. Execute

```solidity
AgentVault.executeSwap(bytes32 mandateId, Intent reveal, address router, address[] path, uint256 deadline)
```

In one transaction: the governor recomputes the Poseidon commitment from the reveal and marks the mandate used; the vault enforces its [nine limits](risk-controls.md#vault-limits); it approves the exact amount, swaps, resets the approval to zero, and checks the received amount. Because reveal and execution are atomic, there is no window to front-run.

## 7. Settle

The Settlement agent verifies the execution on-chain and its own fee, triggers the treasury's strategy bounty, seals the full decision log to the auditor, and calls:

```solidity
RiskGovernor.recordSettlement(bytes32 mandateId, bytes32 settlementHash, bytes32 encryptedLogHash)
```

## Exceptional paths

| Situation | Outcome |
|---|---|
| Intent outside policy | proof cannot be generated; nothing on-chain |
| Risk score below floor / refusal | `Rejected`; proposer reputation debited |
| Vault refuses execution (market moved, cooldown, drawdown) | the Signal agent calls `cancelMandate`; the approval can never fire later |
| Mandate not executed before `expiry` | anyone may call `expireMandate` |
| System paused | proposals and executions revert until the owner resumes |
