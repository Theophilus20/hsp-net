// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ISwapRouter} from "../interfaces/IHspNet.sol";

/// @notice Constant-product (x·y=k, 0.3% fee) multi-pool router with a Uniswap-V2 surface.
///         Stands in for HSKSwap on local/test networks so the full pipeline is reproducible.
contract MockSwapRouter is ISwapRouter {
    using SafeERC20 for IERC20;

    struct Pool {
        uint256 reserveA; // reserve of the lower-address token
        uint256 reserveB;
    }

    mapping(bytes32 => Pool) public pools;

    event LiquidityAdded(address indexed tokenA, address indexed tokenB, uint256 amountA, uint256 amountB);
    event Swap(address indexed sender, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut);

    error NoLiquidity();
    error Expired();
    error InsufficientOutput();
    error BadPath();

    function _key(address a, address b) internal pure returns (bytes32, bool flipped) {
        return a < b ? (keccak256(abi.encode(a, b)), false) : (keccak256(abi.encode(b, a)), true);
    }

    function addLiquidity(address tokenA, address tokenB, uint256 amountA, uint256 amountB) external {
        IERC20(tokenA).safeTransferFrom(msg.sender, address(this), amountA);
        IERC20(tokenB).safeTransferFrom(msg.sender, address(this), amountB);
        (bytes32 k, bool flipped) = _key(tokenA, tokenB);
        Pool storage p = pools[k];
        if (flipped) {
            p.reserveA += amountB;
            p.reserveB += amountA;
        } else {
            p.reserveA += amountA;
            p.reserveB += amountB;
        }
        emit LiquidityAdded(tokenA, tokenB, amountA, amountB);
    }

    function getReserves(address tokenIn, address tokenOut) public view returns (uint256 rIn, uint256 rOut) {
        (bytes32 k, bool flipped) = _key(tokenIn, tokenOut);
        Pool storage p = pools[k];
        (rIn, rOut) = flipped ? (p.reserveB, p.reserveA) : (p.reserveA, p.reserveB);
    }

    function _amountOut(uint256 amountIn, uint256 rIn, uint256 rOut) internal pure returns (uint256) {
        if (rIn == 0 || rOut == 0) revert NoLiquidity();
        uint256 inWithFee = amountIn * 997;
        return (inWithFee * rOut) / (rIn * 1000 + inWithFee);
    }

    function getAmountsOut(uint256 amountIn, address[] calldata path) public view returns (uint256[] memory amounts) {
        if (path.length < 2) revert BadPath();
        amounts = new uint256[](path.length);
        amounts[0] = amountIn;
        for (uint256 i; i < path.length - 1; ++i) {
            (uint256 rIn, uint256 rOut) = getReserves(path[i], path[i + 1]);
            amounts[i + 1] = _amountOut(amounts[i], rIn, rOut);
        }
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts) {
        if (block.timestamp > deadline) revert Expired();
        amounts = getAmountsOut(amountIn, path);
        if (amounts[amounts.length - 1] < amountOutMin) revert InsufficientOutput();
        IERC20(path[0]).safeTransferFrom(msg.sender, address(this), amountIn);
        for (uint256 i; i < path.length - 1; ++i) {
            (bytes32 k, bool flipped) = _key(path[i], path[i + 1]);
            Pool storage p = pools[k];
            if (flipped) {
                p.reserveB += amounts[i];
                p.reserveA -= amounts[i + 1];
            } else {
                p.reserveA += amounts[i];
                p.reserveB -= amounts[i + 1];
            }
        }
        IERC20(path[path.length - 1]).safeTransfer(to, amounts[amounts.length - 1]);
        emit Swap(msg.sender, path[0], path[path.length - 1], amountIn, amounts[amounts.length - 1]);
    }
}
