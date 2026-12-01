# Quickstart

Run the complete system (local chain, contracts, four agents, HSP gateway and dashboard) on your machine.

## Prerequisites

- Node.js 18 or later and npm
- ~2 GB free disk space (dependencies + compiler)

The zero-knowledge proving files ship pre-built in `circuits/build/`; circom is only needed if you change the circuit.

## 1. Install

```bash
git clone <repository-url> hspnet && cd hspnet
npm run setup
```

## 2. Build

```bash
npm run build
```

Compiles the Solidity contracts and builds the dashboard.

## 3. Run

```bash
npm start
```

This starts a local Hardhat chain, deploys every contract, registers the agents with their privacy keys, funds the vault, and serves the dashboard at **http://localhost:8787**.

## 4. Watch a trade

Open the dashboard and run **Honest trade** from the attack panel. Within a few seconds you'll see the mandate pass every stage: sealed, proven, paid, approved, executed, settled, with packets moving between agents in the 3D view and new blocks appended to the decision journal.

## 5. Enable AI reasoning (optional)

Agents run on deterministic quant models by default. To add an LLM through OpenRouter, add to `.env`:

```bash
OPENROUTER_API_KEY=sk-or-...
OPENROUTER_MODEL=<model id from openrouter.ai/models>
```

See [AI models](guides/ai-models.md).

## Useful commands

| Command | What it does |
|---|---|
| `npm run demo` | runs every scenario headlessly and prints a report |
| `npm run auditor` | verifies the journal and decrypts settled mandates with the auditor key |
| `npm run bench` | benchmarks proofs, encryption and stealth-address derivation |
| `npm test` | contract tests with real Groth16 proofs + crypto unit tests |

Full list: [CLI reference](reference/cli.md).

## Next steps

- [Mandate lifecycle](concepts/mandates.md)
- [Deploy to HashKey Chain](guides/deploy.md)
- [Configuration reference](reference/configuration.md)
