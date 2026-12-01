# Smart contracts

Solidity 0.8.24 · OpenZeppelin 5 · EVM target Cancun. Source in `contracts/contracts/`. Deployed addresses per network in `deployments/<network>.json`.

## VaultFactory

Owner-less factory; every user stack is created here. No admin, no upgrade path, no power after wiring.

| Function | Description |
|---|---|
| `createVault(RiskPolicy policy, AgentInit[] agents, address guardian) → (id, vault, governor, registry)` | deploys `AgentRegistry` (with `agents`), `RiskGovernor`, `AgentVault`, all owned by `msg.sender`; wires them once |
| `vaultsOf(address owner) → VaultRecord[]` · `ownerVaultCount(address)` | an owner's vaults |
| `vaultAt(uint256 id)` · `vaultCount()` · `isVault(address)` · `isGovernor(address)` | registry of everything created |

Event: `VaultCreated(id, owner, vault, governor, registry, guardian)`. Errors: `NoAgents`, `TooManyAgents` (max 16). `GovernorDeployer` / `VaultDeployer` hold the creation code so every contract stays under the 24 KB limit.

`AgentRegistry(owner, wirer, AgentInit[])` registers the initial agents in its constructor; `RiskGovernor(Init)` takes a struct (owner, wirer, guardian, registry, verifier, Poseidon, policy, root, timelock); `AgentVault(owner, governor, registry, baseAsset, priceRouter, assets[])` tracks the initial assets. `setVault` / `setGovernor` accept the owner or the one-shot wirer and revert `NotWirer` otherwise.

## RiskGovernor

The constitutional layer: verifies zero-knowledge proofs and risk attestations, runs the mandate state machine, holds the risk policy, and maintains the decision journal. `Ownable2Step`, `EIP712("HSP-Net RiskGovernor", "1")`.

### Mandate functions

| Function | Caller | Description |
|---|---|---|
| `proposeMandate(ProposeParams p, Groth16Proof proof) → bytes32` | Signal role | verifies the policy proof against `(commitment, policyRoot, Poseidon(nonce, sender))` and stores the mandate |
| `submitRiskAttestation(RiskAttestation att, bytes signature)` | anyone (relayer) | accepts the evaluator's EIP-712 / ERC-1271 signature → `Approved` or `Rejected` |
| `consumeApproval(bytes32 id, Intent reveal, address caller)` | vault only | checks the reveal opens the commitment; marks the mandate used |
| `recordExecution(bytes32 id, bytes32 executionHash)` | vault only | journals the execution |
| `recordSettlement(bytes32 id, bytes32 settlementHash, bytes32 encryptedLogHash)` | Settlement role | final state; updates reputation |
| `cancelMandate(bytes32 id)` | proposer | withdraws a proposed or approved mandate |
| `expireMandate(bytes32 id)` | anyone | closes a mandate past its expiry |

### Policy & safety

| Function | Caller | Description |
|---|---|---|
| `tightenPolicy(RiskPolicy p)` | owner | applies immediately if stricter on every field |
| `queuePolicy(RiskPolicy p, uint256 root)` | owner | schedules a looser policy or a new root after `policyTimelock` |
| `activateQueuedPolicy()` / `cancelQueuedPolicy()` | owner | applies / discards the queued change |
| `pause()` | guardian or owner | halts proposals and executions |
| `unpause()` | owner | resumes |
| `setVault(address)` (once) · `setGuardian(address)` | owner | wiring |

### Views

`policy()`, `policyRoot()`, `policyEpoch()`, `getMandate(bytes32)`, `mandateCount()`, `nonces(address)`, `nextMandateBind(address)`, `attestationDigest(RiskAttestation)`, `journalHead()`, `journalLength()`, `journalAt(uint256)`, `getDecisionChain(uint256 from, uint256 count)`, `queuedPolicy()`, `paused()`.

### Types

```solidity
struct RiskPolicy { uint16 maxPositionBps; uint16 maxDailyDrawdownBps; uint16 maxSlippageBps;
                    uint16 minRiskScore; uint16 maxTradesPerDay; uint32 cooldownSeconds; uint32 maxMandateTTL; }
struct ProposeParams { uint256 commitment; bytes32 sealedIntentHash; address evaluator; address executor;
                       uint96 evaluationFee; uint64 expiry; }
struct RiskAttestation { bytes32 mandateId; uint256 commitment; bool approve; uint16 riskScore;
                         bytes32 reasonsHash; bytes32 feeReceiptHash; uint64 deadline; }
struct Intent { address tokenIn; address tokenOut; uint128 amountIn; uint128 minAmountOut; uint256 salt; }
enum MandateStatus { None, Proposed, Approved, Rejected, Executed, Settled, Expired, Cancelled }
```

### Events

`MandateProposed`, `MandateAttested`, `MandateExecuted`, `MandateSettled`, `MandateClosed`, `JournalEntry(index, head, prevHead, mandateId, kind, payloadHash, timestamp)`, `PolicyQueued`, `PolicyActivated`, `VaultSet`, `GuardianSet`, `PausedSet`.

### Errors

`NotRole(role)`, `SystemPaused()`, `InvalidProof()`, `InvalidCommitment()`, `InvalidExpiry()`, `BadStatus(status)`, `MandateExpired()`, `AttestationExpired()`, `AttestationMismatch()`, `BadSignature()`, `RevealMismatch()`, `NotExecutor()`, `OnlyVault()`, `NotProposer()`, `NotLooser()`, `NothingQueued()`, `TimelockActive(eta)`, `VaultAlreadySet()`, `NotGuardian()`, `NotYetExpired()`, `InvalidPolicy()`.

## AgentVault

Holds capital. `executeSwap` is the only path that moves it. `Ownable2Step`, `ReentrancyGuard`.

| Function | Caller | Description |
|---|---|---|
| `executeSwap(bytes32 id, Intent reveal, address router, address[] path, uint256 deadline) → uint256` | Execution role | enforces the [nine limits](../concepts/risk-controls.md#vault-limits); exact approve → swap → approval reset to 0 |
| `deposit(address token, uint256 amount)` | anyone | deposit a tracked asset |
| `withdraw(address token, address to, uint256 amount)` | owner | agents can never withdraw |
| `setRouter(address, bool)` · `setPriceRouter(address)` · `trackAsset(address)` | owner | market configuration (max 8 tracked assets) |
| `nav()` · `assets()` · `riskState()` | view | NAV in the base asset, tracked assets, daily risk counters |

**Events:** `SwapExecuted`, `Deposited`, `Withdrawn`, `DayRolled`, `RouterSet`, `PriceRouterSet`, `AssetTracked`.
**Errors:** `NotExecutionAgent()`, `RouterNotAllowed()`, `BadPath()`, `UntrackedAsset(token)`, `PositionTooLarge(notional, limit)`, `SlippageTooLoose(minOut, floor)`, `TooManyTrades()`, `CooldownActive(readyAt)`, `DrawdownBreached(navAfter, floor)`, `InsufficientOutput(got, minOut)`, `ResidualAllowance()`, `TooManyAssets()`.

## AgentRegistry

Agent identities: one role per address, X25519 encryption key, ERC-5564 stealth meta-address, reputation.

| Function | Caller | Description |
|---|---|---|
| `register(address agent, Role role, bytes32 encPubKey, bytes stealthMeta, string uri)` | owner | registers an agent (roles: Signal, Risk, Execution, Settlement, Auditor) |
| `setActive(address, bool)` | owner | enable / disable |
| `rotateKeys(bytes32 encPubKey, bytes stealthMeta)` | the agent | rotate privacy keys (never the role) |
| `recordOutcome(address, bool)` | governor only | reputation counters |
| `hasRole(address, Role)` · `getAgent(address)` · `agentCount()` · `agentAt(i)` | view | |

**Events:** `AgentRegistered`, `AgentStatusChanged`, `AgentKeysRotated`, `AgentOutcome`, `GovernorSet`.

## StealthAnnouncer

ERC-5564 announcer: `announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata)` emits `Announcement`. Scheme `1` = secp256k1 with view tags; metadata = view tag ‖ mandate id.

## PolicyVerifier & Poseidon

- `PolicyVerifier.verifyProof(uint[2] a, uint[2][2] b, uint[2] c, uint[3] pub) → bool`: Groth16 verifier generated by snarkjs from `circuits/policy.circom`.
- `PoseidonT3.hash(uint[2])`, `PoseidonT6.hash(uint[5])`: circomlib-compatible Poseidon, deployed once and called by address.

## Sandbox market (test networks)

`MockUSDC3009` (USDC with EIP-3009 `transferWithAuthorization`), `MockERC20` (WHSK, WETH, WBTC), `MockSwapRouter` (constant-product pools with a Uniswap V2 interface). On mainnet, set `HSKSWAP_ROUTER` to use HSKSwap instead.

## Gas

| Call | Average gas |
|---|---|
| `proposeMandate` | ~535k (includes Groth16 pairing check and Poseidon) |
| `submitRiskAttestation` | ~151k |
| `executeSwap` | ~492k |
| `recordSettlement` | ~130k |
| `transferWithAuthorization` (HSP settlement) | ~86k |
