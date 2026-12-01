// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {HspTypes, IAgentRegistry} from "./interfaces/IHspNet.sol";

/// @title AgentRegistry
/// @notice Identity layer of the agent society. Every agent publishes:
///   - a role (one role per address → no agent can both propose and approve)
///   - an X25519 encryption key (sealed intents / encrypted reasoning are addressed to it)
///   - an ERC-5564 stealth meta-address (fees are paid to one-time stealth addresses,
///     so an agent's revenue stream is unlinkable on-chain)
///   - an on-chain reputation counter updated only by the RiskGovernor.
contract AgentRegistry is Ownable2Step, IAgentRegistry {
    /// @notice Initial agent set, registered atomically at construction (used by VaultFactory).
    struct AgentInit {
        address agent;
        HspTypes.Role role;
        bytes32 encPubKey;
        bytes stealthMetaAddress;
        string metadataURI;
    }

    struct Agent {
        HspTypes.Role role;
        bool active;
        uint32 successes;
        uint32 failures;
        uint64 registeredAt;
        bytes32 encPubKey; // X25519 public key
        bytes stealthMetaAddress; // 66 bytes: compressed spendPub || compressed viewPub
        string metadataURI;
    }

    mapping(address => Agent) private _agents;
    address[] private _agentList;
    address public governor;
    /// @notice One-shot wiring authority (the factory that created this registry). It can only call
    ///         setGovernor once, and has no other power.
    address public immutable wirer;

    event AgentRegistered(address indexed agent, HspTypes.Role indexed role, bytes32 encPubKey, bytes stealthMetaAddress, string metadataURI);
    event AgentStatusChanged(address indexed agent, bool active);
    event AgentKeysRotated(address indexed agent, bytes32 encPubKey, bytes stealthMetaAddress);
    event AgentOutcome(address indexed agent, bool success, uint32 successes, uint32 failures);
    event GovernorSet(address indexed governor);

    error AlreadyRegistered();
    error NotRegistered();
    error InvalidRole();
    error InvalidStealthMeta();
    error OnlyGovernor();
    error GovernorAlreadySet();
    error NotWirer();

    constructor(address owner_, address wirer_, AgentInit[] memory agents_) Ownable(owner_) {
        wirer = wirer_;
        for (uint256 i; i < agents_.length; ++i) {
            AgentInit memory a = agents_[i];
            _register(a.agent, a.role, a.encPubKey, a.stealthMetaAddress, a.metadataURI);
        }
    }

    function setGovernor(address governor_) external {
        if (msg.sender != owner() && msg.sender != wirer) revert NotWirer();
        if (governor != address(0)) revert GovernorAlreadySet();
        governor = governor_;
        emit GovernorSet(governor_);
    }

    function register(
        address agent,
        HspTypes.Role role,
        bytes32 encPubKey,
        bytes calldata stealthMetaAddress,
        string calldata metadataURI
    ) external onlyOwner {
        _register(agent, role, encPubKey, stealthMetaAddress, metadataURI);
    }

    function _register(
        address agent,
        HspTypes.Role role,
        bytes32 encPubKey,
        bytes memory stealthMetaAddress,
        string memory metadataURI
    ) internal {
        if (role == HspTypes.Role.None) revert InvalidRole();
        if (_agents[agent].role != HspTypes.Role.None) revert AlreadyRegistered();
        if (stealthMetaAddress.length != 0 && stealthMetaAddress.length != 66) revert InvalidStealthMeta();
        _agents[agent] = Agent({
            role: role,
            active: true,
            successes: 0,
            failures: 0,
            registeredAt: uint64(block.timestamp),
            encPubKey: encPubKey,
            stealthMetaAddress: stealthMetaAddress,
            metadataURI: metadataURI
        });
        _agentList.push(agent);
        emit AgentRegistered(agent, role, encPubKey, stealthMetaAddress, metadataURI);
    }

    function setActive(address agent, bool active) external onlyOwner {
        if (_agents[agent].role == HspTypes.Role.None) revert NotRegistered();
        _agents[agent].active = active;
        emit AgentStatusChanged(agent, active);
    }

    /// @notice Agents may rotate their own privacy keys (never their role).
    function rotateKeys(bytes32 encPubKey, bytes calldata stealthMetaAddress) external {
        Agent storage a = _agents[msg.sender];
        if (a.role == HspTypes.Role.None) revert NotRegistered();
        if (stealthMetaAddress.length != 0 && stealthMetaAddress.length != 66) revert InvalidStealthMeta();
        a.encPubKey = encPubKey;
        a.stealthMetaAddress = stealthMetaAddress;
        emit AgentKeysRotated(msg.sender, encPubKey, stealthMetaAddress);
    }

    function recordOutcome(address agent, bool success) external {
        if (msg.sender != governor) revert OnlyGovernor();
        Agent storage a = _agents[agent];
        if (success) a.successes++;
        else a.failures++;
        emit AgentOutcome(agent, success, a.successes, a.failures);
    }

    function hasRole(address agent, HspTypes.Role role) external view returns (bool) {
        Agent storage a = _agents[agent];
        return a.active && a.role == role;
    }

    function getAgent(address agent) external view returns (Agent memory) {
        return _agents[agent];
    }

    function agentCount() external view returns (uint256) {
        return _agentList.length;
    }

    function agentAt(uint256 i) external view returns (address) {
        return _agentList[i];
    }
}
