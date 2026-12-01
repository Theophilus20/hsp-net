# Decision journal & audit

Every state change in `RiskGovernor` appends an entry to an on-chain **hash chain**:

```
head(i) = keccak256(head(i−1), i, mandateId, kind, payloadHash, timestamp)
```

`journalHead` holds the latest head, `journalAt(i)` any historical head, and each append emits a `JournalEntry` event with all fields. Anyone can replay the events and recompute every link; changing any past entry breaks every later head.

## Entry kinds

| Kind | Written when | payloadHash commits to |
|---|---|---|
| `Proposed` | a mandate is proposed | commitment, sealed-intent hash, policy root, policy epoch |
| `Approved` / `Rejected` | an attestation is accepted | EIP-712 digest, encrypted-reasons hash |
| `Executed` | the vault executes | execution hash (tokens, amounts, NAV after, block) |
| `Settled` | settlement is recorded | settlement hash (all HSP receipts + execution tx), encrypted-log hash |
| `Cancelled` / `Expired` | a mandate is withdrawn or times out | n/a |
| `PolicyChanged` | policy or root changes | policy, root, epoch |
| `Paused` / `Unpaused` | circuit breaker | caller |

## What an auditor can prove

With only an RPC endpoint, the deployment addresses, the ciphertext store and the auditor's view key:

1. **Integrity**: the recomputed head equals the on-chain `journalHead`.
2. **Completeness**: every settled mandate has a sealed decision log whose keccak hash matches the chain.
3. **Truthfulness**: each decrypted intent opens the on-chain Poseidon commitment.
4. **Economics**: every HSP receipt in the log matches the `settlementHash` on-chain.

The CLI tool performs all four checks → [Audit a deployment](../guides/audit.md).
