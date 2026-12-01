# Audit a deployment

An auditor needs four things: an RPC endpoint, the deployment addresses, the ciphertext store, and the auditor's X25519 view key. Nothing else has to be trusted.

## CLI

```bash
npm run auditor                                   # local
npm --prefix agents run auditor -- --network hskTestnet
```

The tool:

1. rebuilds the decision journal from `JournalEntry` events and recomputes every head up to `journalHead`;
2. for every `MandateSettled` event, loads the sealed decision log by its on-chain hash and checks the ciphertext hash;
3. decrypts it with the view key;
4. checks the decrypted intent opens the on-chain Poseidon commitment.

```
Journal: 79 entries · recomputed head 0xfc8d6747d0ebabce… == on-chain head (OK)
  OK 0x8866dd77cb…  USDC→WHSK  risk=10000  hsp=$0.50+$0.25+$1.00  ciphertext matches chain · plaintext opens commitment
Settled mandates verified: 17/17
```

The exit code is non-zero if any check fails.

## Dashboard

1. Open **Settings → Auditor view key** and paste the key (it is stored only in that browser tab).
2. Switch the lens to **Auditor**.

Sealed intents, the Risk agent's reasoning and decision logs are decrypted in the browser; the server only ever returns ciphertext from `GET /api/sealed/:mandateId`.

On test networks a **Use demo key** button is available to signed-in users for demonstration. It does not exist on mainnet.

## Recompute the journal without the key

The journal itself is public. In the dashboard, **Decision journal → Recompute chain** verifies every link; `GET /api/journal` returns the same verification, and anyone can recompute it from the events with the formula in [Decision journal](../concepts/journal.md).
