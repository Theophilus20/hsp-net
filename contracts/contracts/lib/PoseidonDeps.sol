// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Pulls the circomlib-compatible Poseidon libraries into the build. They are deployed once as
// standalone contracts and called by address (their `hash` is `pure`, so a STATICCALL is safe and
// library call-protection does not apply). Compiled WITHOUT viaIR — see hardhat.config.ts.
import {PoseidonT3} from "poseidon-solidity/PoseidonT3.sol";
import {PoseidonT6} from "poseidon-solidity/PoseidonT6.sol";
