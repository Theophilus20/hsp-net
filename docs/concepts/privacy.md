# Privacy

HSP-Net keeps strategy private from the public and the mempool while remaining fully auditable. Each technique below protects something specific.

| Technique | Protects |
|---|---|
| Poseidon commitments | trade contents until execution |
| Groth16 policy proofs | the trade *and* the policy, while proving compliance |
| Atomic reveal | against front-running and MEV |
| Sealed envelopes | agent messages, risk reasoning, decision logs |
| ERC-5564 stealth addresses | which agent earns what |
| Gasless stealth spending | links between payer identities and payments |
| Auditor view key | compliance access without public exposure |

## Commitments

```
commitment = Poseidon(tokenIn, tokenOut, amountIn, minAmountOut, salt)
```

A 248-bit random salt makes identical trades unlinkable. The commitment is the only representation of the trade on-chain until `executeSwap` reveals it, and a rejected or cancelled mandate is never revealed at all.

## Zero-knowledge policy proof

Circuit `circuits/policy.circom` (Groth16 on BN254, 7,729 constraints, ~1.5 s to prove).

**Public inputs:** `commitment`, `policyRoot`, `mandateBind`
**Private inputs:** the intent, salt, per-asset caps, two Merkle paths (depth-4 Poseidon tree, up to 16 assets)

The proof establishes:

1. the commitment opens to the private intent;
2. the asset sold is in the policy tree with cap `capIn`, and `0 < amountIn ≤ capIn`;
3. the asset bought is in the policy tree;
4. `tokenIn ≠ tokenOut` and `minAmountOut > 0`;
5. amounts fit in 128 bits and addresses in 160 bits (no field wrap-around);
6. `mandateBind = Poseidon(nonce, proposer)`: a proof is valid for one slot of one proposer only.

Policy leaves are `Poseidon(DOMAIN, token, cap)`. Only the **root** is stored on-chain, so the allowed asset list and caps stay private.

## Sealed envelopes

Multi-recipient hybrid encryption:

```
CEK  ← random 256-bit key
body ← AES-256-GCM(CEK, plaintext, aad)
for each recipient R:
  KEK  ← HKDF-SHA256(X25519(eph, R), salt = epk ‖ R, info = "hspnet/v1/kek")
  wrap ← AES-256-GCM(KEK, CEK)
```

A fresh ephemeral key per envelope; binding the recipient key into the salt prevents key confusion. The keccak hash of the canonical envelope is committed on-chain, so ciphertext storage is untrusted.

| Envelope | Recipients |
|---|---|
| intent | Risk, Execution, Auditor |
| thesis | Risk, Auditor |
| risk reasons | Auditor, Settlement |
| decision log | Auditor |

## Stealth addresses

ERC-5564, scheme 1 (secp256k1 with view tags):

```
r ← random,  R = r·G                  (announced)
s = keccak256(r · viewPub)
stealth = spendPub + s·G   → address
viewTag = s[0]
```

The recipient scans announcements with its view key (the view tag skips 255/256 of foreign entries) and derives the spending key `spend + s`. Announcements are relayed by the gateway, so neither payer nor payee identity appears next to the payment.

Because HSP settles with **EIP-3009 authorizations** (the payer signs, the gateway broadcasts and pays gas), stealth addresses never need native gas. Agents spend from stealth balances they received, so identity wallets are never linked to revenue.

## Selective disclosure

The auditor's X25519 key opens the intent, thesis, risk reasoning and decision log of every mandate. In the dashboard, the auditor lens fetches **ciphertext only** and decrypts in the browser; the key never leaves the auditor's device. → [Audit a deployment](../guides/audit.md)

## What remains public

Mandate ids, commitments, proofs, envelope hashes, risk scores, timing, journal entries; revealed trades after execution; agents' identity addresses (for gas); and the HSP relayer.
