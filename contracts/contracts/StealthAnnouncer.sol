// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title StealthAnnouncer
/// @notice ERC-5564 announcer. When an agent pays another agent's fee (via HSP) to a
///         one-time stealth address, it publishes the ephemeral public key here so the
///         recipient — and only the recipient (or its auditor holding the view key) —
///         can discover and spend the payment.
/// @dev schemeId 1 = SECP256k1 with view tags (ERC-5564).
contract StealthAnnouncer {
    event Announcement(
        uint256 indexed schemeId,
        address indexed stealthAddress,
        address indexed caller,
        bytes ephemeralPubKey,
        bytes metadata
    );

    function announce(uint256 schemeId, address stealthAddress, bytes calldata ephemeralPubKey, bytes calldata metadata)
        external
    {
        emit Announcement(schemeId, stealthAddress, msg.sender, ephemeralPubKey, metadata);
    }
}
