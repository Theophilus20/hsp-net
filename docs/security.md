# Security

HSP-Net assumes any single agent, the AI model, the server operator's machine, or the market can misbehave. The table maps each threat to the independent control that contains it.

## Threat model

| Threat | Defence |
|---|---|
| Prompt-injected or hallucinating AI | out-of-policy trades are unprovable (ZK gate); the Risk agent re-checks; the vault enforces again |
| Compromised Risk agent approves everything | the ZK gate and the nine vault limits still hold; it cannot raise size or slippage |
| Signal shows the Risk agent a fake trade | the Risk agent checks that the decrypted plaintext opens the on-chain commitment |
| Compromised Execution agent | the reveal must open the commitment; mandates are single-use; only `executeSwap` moves funds |
| Front-running / MEV | nothing readable before execution; reveal and swap are atomic |
| Proof theft / replay | the proof is bound to `Poseidon(nonce, msg.sender)` |
| Stolen operator key widens limits | loosening sits in the timelock; tightening and pause are instant |
| Market moves after approval | live-quote slippage floor; the limit price is enforced; stale mandates are cancelled |
| Flash drawdown | post-trade NAV breaker against day-open NAV |
| Residual token allowances | exact approve, then reset to 0, asserted in the same transaction |
| History rewriting | hash-chained journal, recomputable by anyone |
| Unpaid work / free-riding agents | the Risk agent refuses unpaid work; the fee receipt hash is inside the signed approval |
| Linkable agent revenue | stealth payees plus gasless stealth spending |
| Abuse of a public dashboard | wallet sign-in, per-wallet and global rate limits, owner-only controls |
| Server reading sealed data | the API serves ciphertext only; the auditor decrypts in the browser |
| Accidental redeploy on RPC errors | refuses to start; redeploys only when the deployment file is deleted |

## Tests

- **Contracts:** `cd contracts && npx hardhat test` runs 22 tests with real Groth16 proofs: the ZK gate, replay binding, attestation, reveal, NAV cap, slippage, cooldown, drawdown, timelock, pause and EIP-3009.
- **Crypto:** `cd agents && npm test` covers envelope confidentiality and tamper detection, the stealth round trip, the Poseidon tree, and JSON extraction.
- **End to end:** `npm run demo` runs every scenario; `npm run auditor` performs independent verification.

## Known limitations

- **Trusted setup:** the bundled powers-of-tau and phase-2 are a local ceremony. Use a public ptau and a multi-party phase-2 before mainnet value.
- **Sandbox market:** prices come from the sandbox router unless `HSKSWAP_ROUTER` is set. NAV uses the router's spot quote; use a TWAP/oracle adapter in production.
- **HSP:** the local gateway mirrors the documented HSP flow. Real HSP needs IP allowlisting and funded payer wallets.
- **Announcement timing:** the gateway relays stealth announcements one by one. Batching would resist timing analysis better.
- **Demo auditor key:** available to signed-in users on test networks for demonstrations (`DEMO_AUDITOR_KEY=0` disables it); never on mainnet.
- **Agent log lines** are machine output and stay in English in every UI language.
