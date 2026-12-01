// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Shared types for the HSP-Net shielded agent economy.
library HspTypes {
    enum Role {
        None,
        Signal,
        Risk,
        Execution,
        Settlement,
        Auditor
    }

    enum MandateStatus {
        None,
        Proposed, // sealed intent committed + ZK policy proof verified
        Approved, // Risk Agent attested (EIP-712 / ERC-1271) after being paid via HSP
        Rejected, // Risk Agent refused or score below floor
        Executed, // vault revealed + executed under hard invariants
        Settled, // settlement agent wrote HSP receipt + encrypted log hash
        Expired,
        Cancelled
    }

    /// @dev Entire policy packs into ONE storage slot (16+16+16+16+16+32+32 = 144 bits).
    struct RiskPolicy {
        uint16 maxPositionBps; // max notional per trade as % of NAV
        uint16 maxDailyDrawdownBps; // NAV may not drop more than this from day open
        uint16 maxSlippageBps; // minAmountOut must be within this of the on-chain quote
        uint16 minRiskScore; // soft-gate floor for the Risk Agent's score (0..10000)
        uint16 maxTradesPerDay;
        uint32 cooldownSeconds;
        uint32 maxMandateTTL;
    }

    /// @dev The plaintext intent. Only ever revealed inside the execution transaction.
    struct Intent {
        address tokenIn;
        address tokenOut;
        uint128 amountIn;
        uint128 minAmountOut;
        uint256 salt; // field element < SNARK_SCALAR_FIELD
    }

    struct Groth16Proof {
        uint256[2] a;
        uint256[2][2] b;
        uint256[2] c;
    }

    struct RiskAttestation {
        bytes32 mandateId;
        uint256 commitment;
        bool approve;
        uint16 riskScore; // 0 (reckless) .. 10000 (very safe)
        bytes32 reasonsHash; // keccak of the ENCRYPTED reasoning envelope (auditor-decryptable)
        bytes32 feeReceiptHash; // HSP payment receipt the evaluator acknowledges receiving
        uint64 deadline;
    }
}

interface IPolicyVerifier {
    function verifyProof(
        uint256[2] calldata _pA,
        uint256[2][2] calldata _pB,
        uint256[2] calldata _pC,
        uint256[3] calldata _pubSignals
    ) external view returns (bool);
}

interface IAgentRegistry {
    function hasRole(address agent, HspTypes.Role role) external view returns (bool);
    function recordOutcome(address agent, bool success) external;
}

interface IRiskGovernor {
    function policy() external view returns (HspTypes.RiskPolicy memory);
    function paused() external view returns (bool);
    function consumeApproval(bytes32 mandateId, HspTypes.Intent calldata intent, address caller) external;
    function recordExecution(bytes32 mandateId, bytes32 executionHash) external;
}

/// @notice Minimal Uniswap-V2-style router surface (HSKSwap V2 pools / adapters implement this).
interface ISwapRouter {
    function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory amounts);

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);
}
