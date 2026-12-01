# Deploy to HashKey Chain

## Networks

| | Testnet | Mainnet |
|---|---|---|
| Chain ID | 133 | 177 |
| RPC (primary / fallback) | `https://testnet.hsk.xyz` / `https://testnet.hskchain.net` | `https://mainnet.hsk.xyz` / `https://mainnet.hskchain.net` |
| Explorer | https://testnet-explorer.hskchain.net | https://hsk.blockscout.com |
| Faucet | https://faucet.hsk.xyz | n/a |

The agents fail over between both official RPCs automatically.

## 1. Configure

```bash
# .env (repository root)
NETWORK=hskTestnet                 # or hskMainnet
DEPLOYER_PRIVATE_KEY=0x...         # funded with HSK
AGENT_SEED=<long random string>    # agent keys derive from this  # keep it secret and stable
```

## 2. Deploy

```bash
npm start
```

On first run against a network with no `deployments/<network>.json`, the shared contracts and the owner-less `VaultFactory` are deployed, then a public **demo vault** is created through the factory, funded (sandbox market) and its agents receive gas. The deployment file is written and the agents start. User vaults are created later by users themselves.

Approximate testnet cost: about 40M gas for everything (≈0.04 HSK at 1 gwei) plus 0.008 HSK of gas per demo agent. `createVault` alone is ≈7.6M gas, paid by whoever creates the vault.

> **Redeploy protection.** On public networks the app never redeploys over an existing deployment file, and refuses to start if the RPC is unreachable. Delete the file to redeploy deliberately.

### Interrupted deployments resume

Every step is checkpointed to `deployments/<network>.partial.json`. If the RPC drops or the deployer runs out of gas, fund it and start again: finished contracts are reused, only the remaining steps run. You can also pre-seed the checkpoint with addresses of existing stateless contracts (tokens, router, Poseidon, verifier, announcer) to reuse them.

### Testnet faucet for new users

The host sponsors gas and fee money for each user's first vault (`USER_AGENT_GAS`, default 0.004 HSK per transacting agent; `SPONSOR_MAX_VAULTS`, default 50), keeping `SPONSOR_RESERVE` (0.003 HSK) back for the demo vault. Top up the deployer from the faucet to sponsor more users. Mainnet never sponsors.

## 3. Verify contracts

```bash
cd contracts
npx hardhat run scripts/verify.ts --network hskTestnet
node scripts/blockscoutFlat.js hskTestnet RiskGovernor MockUSDC3009 WHSK WETH WBTC
```

The HSK explorer API rejects request bodies of 100 KB or more; the second command verifies the largest contracts from comment-stripped flattened source (identical bytecode, reported as a partial match).

## 4. Ownership

There is nothing to hand over for user vaults: each is owned by its creator from block zero. Only the demo vault belongs to the deployer; `npm --prefix agents run transfer-ownership` can move it to another wallet (two-step).

## 5. Host the agents and dashboard

The agents must run continuously; use an always-on host.

**Docker**

```bash
docker build -t hspnet .
docker run -p 8787:8787 --env-file .env -e NETWORK=hskTestnet -v hspnet-data:/app/agents/.data hspnet
```

**Railway** (recommended)

1. New Project → Deploy from GitHub repo → select this repository. `railway.json` makes Railway build the `Dockerfile`, health-check `/api/vaults` and keep exactly **one** replica (agents manage their own nonces; never scale out).
2. Variables: `NETWORK=hskTestnet`, `DEPLOYER_PRIVATE_KEY`, `AGENT_SEED` (the same values used for the deployment, so the agents keep their keys), optionally `OPENROUTER_API_KEY` + `OPENROUTER_MODEL`. Railway sets `PORT` itself.
3. Volumes → add a volume with mount path `/app/agents/.data` (sealed envelopes + owners' trading rules survive redeploys).
4. Settings → Networking → Generate Domain. That URL is your public dashboard.

`deployments/hskTestnet.json` is committed, so the container attaches to the live contracts and never redeploys.

Fly.io or a VPS work with the same Dockerfile.

## Mainnet checklist

- [ ] A dedicated, funded deployer key (never reuse a testnet key)
- [ ] Real market: `HSKSWAP_ROUTER` (UniswapV2-compatible), `BASE_TOKEN=0x…:6` (USDC/USDT, optional `BASE_SYMBOL`), `MAINNET_ASSETS=WHSK:0x…:18,WETH:0x…:18,WBTC:0x…:8`: no mock tokens are deployed on mainnet
- [ ] Public powers-of-tau and multi-party phase-2 for the circuit (`circuits/build.sh`), verifier redeployed
- [ ] Contracts verified (`VaultFactory`, `GovernorDeployer`, `VaultDeployer` + shared contracts)
- [ ] Users fund their own agents' gas (dashboard → Top up agent gas); the host never sponsors on mainnet
- [ ] Real HSP: egress IP allowlisted, `HSP_MODE=mcp`, payer wallets funded, `HSP_APPROVAL=human`
