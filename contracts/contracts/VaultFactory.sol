// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {HspTypes, IAgentRegistry, IPolicyVerifier, IRiskGovernor} from "./interfaces/IHspNet.sol";
import {IPoseidonT3, IPoseidonT6} from "./interfaces/IPoseidon.sol";
import {AgentRegistry} from "./AgentRegistry.sol";
import {RiskGovernor} from "./RiskGovernor.sol";
import {AgentVault} from "./AgentVault.sol";

/// @notice Deploys RiskGovernor instances. Split out of the factory to keep every contract under
///         the 24 KB code-size limit (EIP-170). Stateless and permissionless: a governor deployed
///         through it belongs to whoever is named as `owner` in the init struct.
contract GovernorDeployer {
    function deploy(RiskGovernor.Init calldata i) external returns (address) {
        return address(new RiskGovernor(i));
    }
}

/// @notice Deploys AgentVault instances (see GovernorDeployer for why this is separate).
contract VaultDeployer {
    function deploy(
        address owner,
        IRiskGovernor governor,
        IAgentRegistry registry,
        IERC20 baseAsset,
        address priceRouter,
        address[] calldata assets
    ) external returns (address) {
        return address(new AgentVault(owner, governor, registry, baseAsset, priceRouter, assets));
    }
}

/// @title VaultFactory — one isolated agent economy per user
/// @notice `createVault` deploys, in a single transaction, a complete and fully isolated stack that
///         belongs to the caller from block zero:
///
///           AgentRegistry  — the caller's OWN agents (their keys, their reputation)
///           RiskGovernor   — the caller's policy, guardian, pause switch and decision journal
///           AgentVault     — the caller's capital; only the caller can ever withdraw
///
///         The factory has no owner, no admin and no upgrade path. After wiring the three contracts
///         together it keeps no power over them. Shared pieces are only the stateless ones: the
///         Groth16 verifier, the Poseidon libraries, the price/swap router and the policy-tree root
///         (the asset allowlist + per-trade caps that agents prove against in zero knowledge).
contract VaultFactory {
    struct VaultRecord {
        address owner;
        address vault;
        address governor;
        address registry;
        uint64 createdAt;
    }

    GovernorDeployer public immutable governorDeployer;
    VaultDeployer public immutable vaultDeployer;
    IPolicyVerifier public immutable verifier;
    IPoseidonT3 public immutable poseidon2;
    IPoseidonT6 public immutable poseidon5;
    IERC20 public immutable baseAsset;
    address public immutable priceRouter;
    uint256 public immutable policyRoot;
    uint32 public immutable policyTimelock;

    address[] internal _assets;
    VaultRecord[] internal _vaults;
    mapping(address => uint256[]) internal _byOwner;
    mapping(address => bool) public isVault;
    mapping(address => bool) public isGovernor;

    event VaultCreated(
        uint256 indexed id, address indexed owner, address vault, address governor, address registry, address guardian
    );

    error NoAgents();
    error TooManyAgents();

    constructor(
        GovernorDeployer governorDeployer_,
        VaultDeployer vaultDeployer_,
        IPolicyVerifier verifier_,
        IPoseidonT3 poseidon2_,
        IPoseidonT6 poseidon5_,
        IERC20 baseAsset_,
        address priceRouter_,
        address[] memory assets_,
        uint256 policyRoot_,
        uint32 policyTimelock_
    ) {
        governorDeployer = governorDeployer_;
        vaultDeployer = vaultDeployer_;
        verifier = verifier_;
        poseidon2 = poseidon2_;
        poseidon5 = poseidon5_;
        baseAsset = baseAsset_;
        priceRouter = priceRouter_;
        _assets = assets_;
        policyRoot = policyRoot_;
        policyTimelock = policyTimelock_;
    }

    /// @param policy   the caller's risk policy (validated by the governor)
    /// @param agents   the caller's agent set — hosted agents or self-run ones; registered atomically
    /// @param guardian address allowed to PAUSE (never resume) — typically the caller's guardian agent
    function createVault(HspTypes.RiskPolicy calldata policy, AgentRegistry.AgentInit[] calldata agents, address guardian)
        external
        returns (uint256 id, address vault, address governor, address registry)
    {
        if (agents.length == 0) revert NoAgents();
        if (agents.length > 16) revert TooManyAgents();

        registry = address(new AgentRegistry(msg.sender, address(this), agents));
        governor = governorDeployer.deploy(
            RiskGovernor.Init({
                owner: msg.sender,
                wirer: address(this),
                guardian: guardian,
                registry: IAgentRegistry(registry),
                verifier: verifier,
                poseidon2: poseidon2,
                poseidon5: poseidon5,
                policy: policy,
                policyRoot: policyRoot,
                policyTimelock: policyTimelock
            })
        );
        vault = vaultDeployer.deploy(
            msg.sender, IRiskGovernor(governor), IAgentRegistry(registry), baseAsset, priceRouter, _assets
        );
        RiskGovernor(governor).setVault(vault);
        AgentRegistry(registry).setGovernor(governor);

        id = _vaults.length;
        _vaults.push(VaultRecord(msg.sender, vault, governor, registry, uint64(block.timestamp)));
        _byOwner[msg.sender].push(id);
        isVault[vault] = true;
        isGovernor[governor] = true;
        emit VaultCreated(id, msg.sender, vault, governor, registry, guardian);
    }

    // ─────────────────────────── views ───────────────────────────

    function vaultCount() external view returns (uint256) {
        return _vaults.length;
    }

    function vaultAt(uint256 id) external view returns (VaultRecord memory) {
        return _vaults[id];
    }

    /// @notice Number of vaults an address has created (agent key derivation uses it as an index).
    function ownerVaultCount(address owner) external view returns (uint256) {
        return _byOwner[owner].length;
    }

    function vaultsOf(address owner) external view returns (VaultRecord[] memory out) {
        uint256[] storage ids = _byOwner[owner];
        out = new VaultRecord[](ids.length);
        for (uint256 i; i < ids.length; ++i) out[i] = _vaults[ids[i]];
    }

    function assets() external view returns (address[] memory) {
        return _assets;
    }
}
