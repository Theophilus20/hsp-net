// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice External views onto the deployed poseidon-solidity libraries (circomlib-compatible).
interface IPoseidonT3 {
    function hash(uint256[2] memory) external pure returns (uint256);
}

interface IPoseidonT6 {
    function hash(uint256[5] memory) external pure returns (uint256);
}
