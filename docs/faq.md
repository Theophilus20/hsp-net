# FAQ

**Who trades, and whose money is it?**
The AI agents trade the vault's capital under rules set by the operator (the on-chain owner). Agents can never withdraw; only the owner can.

**Do people need a wallet to use the dashboard?**
No. Viewing is public. A wallet signature (free, no transaction) is only needed to run built-in scenarios or, for the owner, to use the operator console.

**How does HSP fit in?**
Every agent-to-agent fee is an HSP Agentic Payment (x402 v2 Payment Mandate → EIP-3009 authorization → gateway broadcast). A mandate cannot be approved until the Risk agent is paid, and the receipt is part of the signed on-chain approval. → [HSP payments](concepts/hsp-payments.md)

**What exactly is hidden?**
Until execution: tokens, size and limit price of every trade, the policy's asset list and caps, agents' reasoning, and which agent earns what. Stopped trades are never revealed. → [Privacy](concepts/privacy.md)

**Then how can anyone trust it?**
Compliance is proven, not claimed: a zero-knowledge proof for every mandate, hard limits in the vault contract, and a hash-chained journal anyone can recompute. An auditor with the view key can read and verify everything. → [Decision journal](concepts/journal.md)

**Can a prompt injection make the AI approve a bad trade?**
No. The AI can only lower a score; out-of-policy trades cannot be proven; the vault enforces limits regardless. → [Risk controls](concepts/risk-controls.md)

**Which AI models are supported?**
Any model available on OpenRouter, configured per agent. Without one, deterministic quant models are used. → [AI models](guides/ai-models.md)

**Is it real money?**
On testnet, all tokens are test tokens. On mainnet the contracts are real; trades hit a real market when `HSKSWAP_ROUTER` points at HSKSwap.

**Which languages does the dashboard support?**
English, 한국어, 中文 and 日本語, plus dark and light themes. Agent log lines remain in English.

**Does it work on mobile?**
Yes. To sign in on a phone, open the dashboard inside your wallet app's browser.
