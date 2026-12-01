# CLI

Run from the repository root unless noted. Agent tools accept `--network local|hskTestnet|hskMainnet`.

## Project

| Command | Description |
|---|---|
| `npm run setup` | install dependencies for contracts, agents, dashboard and circuits |
| `npm run build` | compile contracts and build the dashboard |
| `npm start` | run agents, API and dashboard (deploys on first run) |
| `npm run demo` | headless run of every scenario with a summary report |
| `npm run auditor` | verify the journal and decrypt settled mandates |
| `npm run bench` | benchmark proving, encryption and stealth-address derivation |
| `npm test` | contract and crypto test suites |
| `npm run dashboard:dev` | dashboard dev server with hot reload (proxies the API) |
| `npm run build:circuit` | rebuild the circuit and Groth16 setup (requires circom) |

## Agent tools

| Command | Description |
|---|---|
| `npm --prefix agents run transfer-ownership -- --network <net> 0xNewOwner` | propose a new owner for vault, governor and registry |
| `npm --prefix agents run e2e:users` | two-user end-to-end check against a running local server: separate vaults, agents, journals, auditor keys, 403s, and an automatic stop-loss/take-profit exit |
| `node agents/node_modules/tsx/dist/cli.mjs agents/src/index.ts --scenario <list>` | run specific scenarios headlessly (`trade,oversize,…` or `all`) |
| `… agents/src/index.ts --network local --require-auth` | local run with wallet sign-in enforced |

## Contracts (`cd contracts`)

| Command | Description |
|---|---|
| `npx hardhat test` | 22 tests with real Groth16 proofs (`REPORT_GAS=1` for a gas table) |
| `npx hardhat run scripts/verify.ts --network <net>` | verify all contracts on the explorer |
| `node scripts/blockscoutFlat.js <net> <names…>` | verify large contracts via flattened source |
| `node scripts/sourcify.js <net> <names…>` | Sourcify verification |
