// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {IPoseidonT3, IPoseidonT6} from "./interfaces/IPoseidon.sol";
import {HspTypes, IPolicyVerifier, IAgentRegistry, IRiskGovernor} from "./interfaces/IHspNet.sol";

/// @title RiskGovernor — the constitutional layer of HSP-Net
/// @notice Every trade in the agent society is a *mandate* that moves through a
///         cryptographic + economic state machine:
///
///   Signal Agent ──proposeMandate(commitment, zkProof)──▶ Proposed
///         │  (intent stays SEALED: only a Poseidon commitment is on-chain; the
///         │   Groth16 proof shows it satisfies the policy tree without revealing it)
///         ▼
///   pays Risk Agent's evaluation fee through HSP (x402 Payment Mandate, stealth payee)
///         ▼
///   Risk Agent ──EIP-712 RiskAttestation (acknowledges fee receipt)──▶ Approved | Rejected
///         ▼
///   Execution Agent ──AgentVault.executeSwap(reveal)──▶ Executed
///         │  (reveal + execute are ATOMIC, so the intent is never public before it lands)
///         ▼
///   Settlement Agent ──recordSettlement(HSP receipt, encrypted log hash)──▶ Settled
///
///  Every transition appends to a keccak hash-chained Decision Journal. Reasoning traces are
///  stored off-chain ENCRYPTED to the auditor's view key; only their hashes live here —
///  private to the public, provable to a regulator (selective disclosure).
contract RiskGovernor is Ownable2Step, EIP712, IRiskGovernor {

    uint256 internal constant SNARK_SCALAR_FIELD =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;

    bytes32 public constant RISK_ATTESTATION_TYPEHASH = keccak256(
        "RiskAttestation(bytes32 mandateId,uint256 commitment,bool approve,uint16 riskScore,bytes32 reasonsHash,bytes32 feeReceiptHash,uint64 deadline)"
    );

    enum JournalKind {
        Proposed,
        Approved,
        Rejected,
        Executed,
        Settled,
        Expired,
        Cancelled,
        PolicyChanged,
        Paused,
        Unpaused
    }

    struct Mandate {
        // slot 0
        address proposer;
        uint64 nonce;
        uint32 createdAt;
        // slot 1
        address evaluator;
        uint64 expiry;
        HspTypes.MandateStatus status;
        // slot 2
        address executor;
        uint96 evaluationFee; // in HSP settlement token raw units (informational, paid off-chain via HSP)
        // slots 3..
        uint256 commitment; // Poseidon(tokenIn, tokenOut, amountIn, minAmountOut, salt)
        bytes32 sealedIntentHash; // keccak of the X25519-encrypted intent envelope
        bytes32 attestationHash;
        bytes32 feeReceiptHash;
        bytes32 executionHash;
        bytes32 settlementHash;
        uint16 riskScore;
    }

    struct ProposeParams {
        uint256 commitment;
        bytes32 sealedIntentHash;
        address evaluator;
        address executor;
        uint96 evaluationFee;
        uint64 expiry;
    }

    // ───────────────────────── immutable wiring ─────────────────────────
    IAgentRegistry public immutable registry;
    IPolicyVerifier public immutable verifier;
    IPoseidonT3 public immutable poseidon2; // Poseidon(2) — mandate binding
    IPoseidonT6 public immutable poseidon5; // Poseidon(5) — intent commitment
    uint32 public immutable policyTimelock; // delay before any LOOSENING of policy takes effect

    address public vault;
    address public guardian;
    bool public paused;

    // ───────────────────────── policy ─────────────────────────
    HspTypes.RiskPolicy internal _policy;
    uint256 public policyRoot; // Poseidon Merkle root of (token, cap) leaves
    uint64 public policyEpoch;

    struct QueuedPolicy {
        HspTypes.RiskPolicy policy;
        uint256 root;
        uint64 eta;
        bool exists;
    }

    QueuedPolicy public queuedPolicy;

    // ───────────────────────── mandates ─────────────────────────
    mapping(bytes32 => Mandate) internal _mandates;
    mapping(address => uint64) public nonces;
    bytes32[] public mandateIds;

    // ───────────────────────── decision journal ─────────────────────────
    bytes32 public journalHead;
    uint256 public journalLength;
    mapping(uint256 => bytes32) public journalAt; // index → head after that entry

    // ───────────────────────── events ─────────────────────────
    event MandateProposed(
        bytes32 indexed mandateId,
        address indexed proposer,
        address indexed evaluator,
        address executor,
        uint256 commitment,
        bytes32 sealedIntentHash,
        uint96 evaluationFee,
        uint64 expiry,
        uint64 nonce
    );
    event MandateAttested(bytes32 indexed mandateId, bool approved, uint16 riskScore, bytes32 reasonsHash, bytes32 feeReceiptHash);
    event MandateExecuted(bytes32 indexed mandateId, address indexed executor, bytes32 executionHash);
    event MandateSettled(bytes32 indexed mandateId, bytes32 settlementHash, bytes32 encryptedLogHash);
    event MandateClosed(bytes32 indexed mandateId, HspTypes.MandateStatus status);
    event JournalEntry(
        uint256 indexed index,
        bytes32 indexed head,
        bytes32 prevHead,
        bytes32 indexed mandateId,
        JournalKind kind,
        bytes32 payloadHash,
        uint64 timestamp
    );
    event PolicyQueued(HspTypes.RiskPolicy policy, uint256 root, uint64 eta);
    event PolicyActivated(HspTypes.RiskPolicy policy, uint256 root, uint64 epoch, bool viaTimelock);
    event VaultSet(address vault);
    event GuardianSet(address guardian);
    event PausedSet(bool paused, address by);

    // ───────────────────────── errors ─────────────────────────
    error NotRole(HspTypes.Role role);
    error SystemPaused();
    error InvalidProof();
    error InvalidCommitment();
    error InvalidExpiry();
    error BadStatus(HspTypes.MandateStatus actual);
    error MandateExpired();
    error AttestationExpired();
    error AttestationMismatch();
    error BadSignature();
    error RevealMismatch();
    error NotExecutor();
    error OnlyVault();
    error NotProposer();
    error NotLooser();
    error NothingQueued();
    error TimelockActive(uint64 eta);
    error VaultAlreadySet();
    error NotGuardian();
    error NotYetExpired();
    error InvalidPolicy();
    error NotWirer();

    modifier onlyRole(HspTypes.Role role) {
        if (!registry.hasRole(msg.sender, role)) revert NotRole(role);
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert SystemPaused();
        _;
    }

    /// @notice Constructor parameters (a struct keeps the constructor below the stack limit).
    struct Init {
        address owner;
        address wirer; // one-shot authority allowed to call setVault (the factory); zero = owner only
        address guardian;
        IAgentRegistry registry;
        IPolicyVerifier verifier;
        IPoseidonT3 poseidon2;
        IPoseidonT6 poseidon5;
        HspTypes.RiskPolicy policy;
        uint256 policyRoot;
        uint32 policyTimelock;
    }

    address public immutable wirer;

    constructor(Init memory i) Ownable(i.owner) EIP712("HSP-Net RiskGovernor", "1") {
        registry = i.registry;
        verifier = i.verifier;
        poseidon2 = i.poseidon2;
        poseidon5 = i.poseidon5;
        policyTimelock = i.policyTimelock;
        wirer = i.wirer;
        guardian = i.guardian;
        _validatePolicy(i.policy);
        _policy = i.policy;
        policyRoot = i.policyRoot;
        policyEpoch = 1;
        emit PolicyActivated(i.policy, i.policyRoot, 1, false);
        if (i.guardian != address(0)) emit GuardianSet(i.guardian);
    }

    // ════════════════════════════ wiring / safety ════════════════════════════

    function setVault(address vault_) external {
        if (msg.sender != owner() && (wirer == address(0) || msg.sender != wirer)) revert NotWirer();
        if (vault != address(0)) revert VaultAlreadySet();
        vault = vault_;
        emit VaultSet(vault_);
    }

    function setGuardian(address guardian_) external onlyOwner {
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    /// @notice Circuit breaker. Guardian (fast, e.g. a monitoring bot) or owner may pause.
    function pause() external {
        if (msg.sender != guardian && msg.sender != owner()) revert NotGuardian();
        paused = true;
        _append(bytes32(0), JournalKind.Paused, bytes32(uint256(uint160(msg.sender))));
        emit PausedSet(true, msg.sender);
    }

    /// @notice Only the human operator may resume.
    function unpause() external onlyOwner {
        paused = false;
        _append(bytes32(0), JournalKind.Unpaused, bytes32(uint256(uint160(msg.sender))));
        emit PausedSet(false, msg.sender);
    }

    // ════════════════════════════ policy (asymmetric timelock) ════════════════════════════

    function policy() external view returns (HspTypes.RiskPolicy memory) {
        return _policy;
    }

    /// @notice Tightening takes effect IMMEDIATELY — safety should never wait.
    function tightenPolicy(HspTypes.RiskPolicy calldata p) external onlyOwner {
        _validatePolicy(p);
        if (!_isStricterOrEqual(p, _policy)) revert NotLooser();
        _activate(p, policyRoot, false);
    }

    /// @notice Any loosening (or a new policy root) must sit in the timelock — an attacker who
    ///         steals the operator key cannot instantly widen limits and drain the vault.
    function queuePolicy(HspTypes.RiskPolicy calldata p, uint256 root) external onlyOwner {
        _validatePolicy(p);
        uint64 eta = uint64(block.timestamp) + policyTimelock;
        queuedPolicy = QueuedPolicy({policy: p, root: root, eta: eta, exists: true});
        emit PolicyQueued(p, root, eta);
    }

    function activateQueuedPolicy() external onlyOwner {
        QueuedPolicy memory q = queuedPolicy;
        if (!q.exists) revert NothingQueued();
        if (block.timestamp < q.eta) revert TimelockActive(q.eta);
        delete queuedPolicy;
        _activate(q.policy, q.root, true);
    }

    function cancelQueuedPolicy() external onlyOwner {
        delete queuedPolicy;
    }

    // ════════════════════════════ mandate lifecycle ════════════════════════════

    /// @notice Signal Agent commits a sealed intent and proves it is policy-compliant in ZK.
    function proposeMandate(ProposeParams calldata p, HspTypes.Groth16Proof calldata proof)
        external
        whenNotPaused
        onlyRole(HspTypes.Role.Signal)
        returns (bytes32 mandateId)
    {
        if (p.commitment == 0 || p.commitment >= SNARK_SCALAR_FIELD) revert InvalidCommitment();
        if (!registry.hasRole(p.evaluator, HspTypes.Role.Risk)) revert NotRole(HspTypes.Role.Risk);
        if (!registry.hasRole(p.executor, HspTypes.Role.Execution)) revert NotRole(HspTypes.Role.Execution);
        if (p.expiry <= block.timestamp || p.expiry > block.timestamp + _policy.maxMandateTTL) revert InvalidExpiry();

        uint64 nonce = nonces[msg.sender]++;
        // bind the proof to (nonce, proposer): a leaked proof cannot be replayed into another slot
        uint256 mandateBind = poseidon2.hash([uint256(nonce), uint256(uint160(msg.sender))]);
        if (!verifier.verifyProof(proof.a, proof.b, proof.c, [p.commitment, policyRoot, mandateBind])) {
            revert InvalidProof();
        }

        mandateId = keccak256(abi.encode(block.chainid, address(this), msg.sender, nonce, p.commitment));
        Mandate storage m = _mandates[mandateId];
        m.proposer = msg.sender;
        m.nonce = nonce;
        m.createdAt = uint32(block.timestamp);
        m.evaluator = p.evaluator;
        m.expiry = p.expiry;
        m.status = HspTypes.MandateStatus.Proposed;
        m.executor = p.executor;
        m.evaluationFee = p.evaluationFee;
        m.commitment = p.commitment;
        m.sealedIntentHash = p.sealedIntentHash;
        mandateIds.push(mandateId);

        _append(mandateId, JournalKind.Proposed, keccak256(abi.encode(p.commitment, p.sealedIntentHash, policyRoot, policyEpoch)));
        emit MandateProposed(
            mandateId, msg.sender, p.evaluator, p.executor, p.commitment, p.sealedIntentHash, p.evaluationFee, p.expiry, nonce
        );
    }

    /// @notice Anyone may relay the evaluator's signed attestation (gasless for the Risk Agent).
    ///         Supports EOAs (ECDSA) and smart-account agents (ERC-1271) for session-key setups.
    function submitRiskAttestation(HspTypes.RiskAttestation calldata att, bytes calldata signature) external {
        Mandate storage m = _mandates[att.mandateId];
        if (m.status != HspTypes.MandateStatus.Proposed) revert BadStatus(m.status);
        if (block.timestamp > m.expiry) revert MandateExpired();
        if (block.timestamp > att.deadline) revert AttestationExpired();
        if (att.commitment != m.commitment) revert AttestationMismatch();

        bytes32 digest = attestationDigest(att);
        if (!SignatureChecker.isValidSignatureNow(m.evaluator, digest, signature)) revert BadSignature();

        bool approved = att.approve && att.riskScore >= _policy.minRiskScore;
        m.status = approved ? HspTypes.MandateStatus.Approved : HspTypes.MandateStatus.Rejected;
        m.attestationHash = digest;
        m.feeReceiptHash = att.feeReceiptHash;
        m.riskScore = att.riskScore;

        _append(att.mandateId, approved ? JournalKind.Approved : JournalKind.Rejected, keccak256(abi.encode(digest, att.reasonsHash)));
        emit MandateAttested(att.mandateId, approved, att.riskScore, att.reasonsHash, att.feeReceiptHash);
        if (!approved) {
            registry.recordOutcome(m.proposer, false); // bad signals cost reputation
            emit MandateClosed(att.mandateId, HspTypes.MandateStatus.Rejected);
        }
    }

    /// @notice Called by the vault inside the execution tx. Verifies the reveal opens the
    ///         commitment that was ZK-proven policy-compliant and approved by the Risk Agent.
    function consumeApproval(bytes32 mandateId, HspTypes.Intent calldata intent, address caller) external whenNotPaused {
        if (msg.sender != vault) revert OnlyVault();
        Mandate storage m = _mandates[mandateId];
        if (m.status != HspTypes.MandateStatus.Approved) revert BadStatus(m.status);
        if (block.timestamp > m.expiry) revert MandateExpired();
        if (caller != m.executor) revert NotExecutor();
        if (intent.salt >= SNARK_SCALAR_FIELD) revert RevealMismatch();
        uint256 c = poseidon5.hash(
            [
                uint256(uint160(intent.tokenIn)),
                uint256(uint160(intent.tokenOut)),
                uint256(intent.amountIn),
                uint256(intent.minAmountOut),
                intent.salt
            ]
        );
        if (c != m.commitment) revert RevealMismatch();
        m.status = HspTypes.MandateStatus.Executed; // single-use: blocks replay & reentrancy
    }

    function recordExecution(bytes32 mandateId, bytes32 executionHash) external {
        if (msg.sender != vault) revert OnlyVault();
        Mandate storage m = _mandates[mandateId];
        if (m.status != HspTypes.MandateStatus.Executed) revert BadStatus(m.status);
        m.executionHash = executionHash;
        _append(mandateId, JournalKind.Executed, executionHash);
        emit MandateExecuted(mandateId, m.executor, executionHash);
    }

    /// @notice Settlement Agent finalises: HSP receipt (payment_request_id / tx hash) + the
    ///         hash of the reasoning log encrypted to the auditor view key.
    function recordSettlement(bytes32 mandateId, bytes32 settlementHash, bytes32 encryptedLogHash)
        external
        onlyRole(HspTypes.Role.Settlement)
    {
        Mandate storage m = _mandates[mandateId];
        if (m.status != HspTypes.MandateStatus.Executed || m.executionHash == bytes32(0)) revert BadStatus(m.status);
        m.status = HspTypes.MandateStatus.Settled;
        m.settlementHash = settlementHash;
        _append(mandateId, JournalKind.Settled, keccak256(abi.encode(settlementHash, encryptedLogHash)));
        registry.recordOutcome(m.proposer, true);
        registry.recordOutcome(m.evaluator, true);
        registry.recordOutcome(m.executor, true);
        emit MandateSettled(mandateId, settlementHash, encryptedLogHash);
        emit MandateClosed(mandateId, HspTypes.MandateStatus.Settled);
    }

    function cancelMandate(bytes32 mandateId) external {
        Mandate storage m = _mandates[mandateId];
        if (msg.sender != m.proposer) revert NotProposer();
        if (m.status != HspTypes.MandateStatus.Proposed && m.status != HspTypes.MandateStatus.Approved) revert BadStatus(m.status);
        m.status = HspTypes.MandateStatus.Cancelled;
        _append(mandateId, JournalKind.Cancelled, bytes32(0));
        emit MandateClosed(mandateId, HspTypes.MandateStatus.Cancelled);
    }

    /// @notice Permissionless garbage collection of stale mandates.
    function expireMandate(bytes32 mandateId) external {
        Mandate storage m = _mandates[mandateId];
        if (m.status != HspTypes.MandateStatus.Proposed && m.status != HspTypes.MandateStatus.Approved) revert BadStatus(m.status);
        if (block.timestamp <= m.expiry) revert NotYetExpired();
        m.status = HspTypes.MandateStatus.Expired;
        _append(mandateId, JournalKind.Expired, bytes32(0));
        emit MandateClosed(mandateId, HspTypes.MandateStatus.Expired);
    }

    // ════════════════════════════ views ════════════════════════════

    function attestationDigest(HspTypes.RiskAttestation calldata att) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    RISK_ATTESTATION_TYPEHASH,
                    att.mandateId,
                    att.commitment,
                    att.approve,
                    att.riskScore,
                    att.reasonsHash,
                    att.feeReceiptHash,
                    att.deadline
                )
            )
        );
    }

    function getMandate(bytes32 mandateId) external view returns (Mandate memory) {
        return _mandates[mandateId];
    }

    function mandateCount() external view returns (uint256) {
        return mandateIds.length;
    }

    /// @notice Returns a window of the hash-chained Decision Journal for audit.
    function getDecisionChain(uint256 fromIndex, uint256 count) external view returns (bytes32[] memory heads) {
        uint256 end = fromIndex + count;
        if (end > journalLength) end = journalLength;
        if (fromIndex >= end) return new bytes32[](0);
        heads = new bytes32[](end - fromIndex);
        for (uint256 i = fromIndex; i < end; ++i) {
            heads[i - fromIndex] = journalAt[i];
        }
    }

    /// @notice Computes the mandate-binding public input the circuit expects for the NEXT proposal.
    function nextMandateBind(address proposer) external view returns (uint256) {
        return poseidon2.hash([uint256(nonces[proposer]), uint256(uint160(proposer))]);
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    // ════════════════════════════ internals ════════════════════════════

    function _append(bytes32 mandateId, JournalKind kind, bytes32 payloadHash) internal {
        bytes32 prev = journalHead;
        uint256 index = journalLength;
        bytes32 head = keccak256(abi.encode(prev, index, mandateId, kind, payloadHash, block.timestamp));
        journalHead = head;
        journalAt[index] = head;
        journalLength = index + 1;
        emit JournalEntry(index, head, prev, mandateId, kind, payloadHash, uint64(block.timestamp));
    }

    function _activate(HspTypes.RiskPolicy memory p, uint256 root, bool viaTimelock) internal {
        _policy = p;
        policyRoot = root;
        uint64 epoch = ++policyEpoch;
        _append(bytes32(0), JournalKind.PolicyChanged, keccak256(abi.encode(p, root, epoch)));
        emit PolicyActivated(p, root, epoch, viaTimelock);
    }

    function _validatePolicy(HspTypes.RiskPolicy memory p) internal pure {
        if (
            p.maxPositionBps == 0 || p.maxPositionBps > 10_000 || p.maxDailyDrawdownBps > 10_000
                || p.maxSlippageBps > 5_000 || p.minRiskScore > 10_000 || p.maxTradesPerDay == 0
                || p.maxMandateTTL == 0
        ) revert InvalidPolicy();
    }

    function _isStricterOrEqual(HspTypes.RiskPolicy memory a, HspTypes.RiskPolicy memory b) internal pure returns (bool) {
        return a.maxPositionBps <= b.maxPositionBps && a.maxDailyDrawdownBps <= b.maxDailyDrawdownBps
            && a.maxSlippageBps <= b.maxSlippageBps && a.minRiskScore >= b.minRiskScore
            && a.maxTradesPerDay <= b.maxTradesPerDay && a.cooldownSeconds >= b.cooldownSeconds
            && a.maxMandateTTL <= b.maxMandateTTL;
    }
}
