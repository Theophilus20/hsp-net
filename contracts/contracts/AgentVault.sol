// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {HspTypes, IAgentRegistry, IRiskGovernor, ISwapRouter} from "./interfaces/IHspNet.sol";

/// @title AgentVault — capital under hard, LLM-proof invariants
/// @notice The only path for capital to move is `executeSwap`, which requires:
///   1. a mandate the RiskGovernor saw ZK-proven policy-compliant AND Risk-Agent approved,
///   2. a reveal that opens the sealed commitment (checked by the governor, single use),
///   3. caller == the mandate's designated Execution Agent,
///   4. an allowlisted router and a path made only of tracked assets,
///   5. trade notional ≤ maxPositionBps of NAV (valued on-chain),
///   6. minAmountOut within maxSlippageBps of the live on-chain quote (agent cannot loosen slippage),
///   7. trade-frequency and cooldown limits,
///   8. post-trade NAV ≥ day-open NAV × (1 − maxDailyDrawdownBps)  (drawdown circuit breaker),
///   9. exact-amount approval that is reset to ZERO in the same tx (no residual allowances).
contract AgentVault is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint256 public constant MAX_ASSETS = 8;

    IRiskGovernor public immutable governor;
    IAgentRegistry public immutable registry;
    IERC20 public immutable baseAsset; // NAV numeraire (USDT / USDC on HSK Chain)

    address public priceRouter; // router used for NAV valuation & slippage reference
    mapping(address => bool) public routerAllowed;
    address[] internal _assets; // tracked non-base assets
    mapping(address => bool) public isTracked;

    // daily risk accounting (one slot)
    uint64 public currentDay;
    uint64 public lastTradeAt;
    uint32 public tradesToday;
    uint256 public dayOpenNav;

    // lifetime stats
    uint256 public totalTrades;
    uint256 public totalVolumeBase;

    event RouterSet(address indexed router, bool allowed);
    event PriceRouterSet(address indexed router);
    event AssetTracked(address indexed asset);
    event Deposited(address indexed token, address indexed from, uint256 amount);
    event Withdrawn(address indexed token, address indexed to, uint256 amount);
    event DayRolled(uint64 indexed day, uint256 openNav);
    event SwapExecuted(
        bytes32 indexed mandateId,
        address indexed executor,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        uint256 notionalBase,
        uint256 navAfter,
        bytes32 executionHash
    );

    error NotExecutionAgent();
    error RouterNotAllowed();
    error BadPath();
    error UntrackedAsset(address token);
    error PositionTooLarge(uint256 notional, uint256 limit);
    error SlippageTooLoose(uint256 minOut, uint256 floor);
    error TooManyTrades();
    error CooldownActive(uint256 readyAt);
    error DrawdownBreached(uint256 navAfter, uint256 floor);
    error InsufficientOutput(uint256 got, uint256 minOut);
    error ResidualAllowance();
    error TooManyAssets();
    error SystemPaused();

    constructor(
        address owner_,
        IRiskGovernor governor_,
        IAgentRegistry registry_,
        IERC20 baseAsset_,
        address priceRouter_,
        address[] memory assets_
    ) Ownable(owner_) {
        governor = governor_;
        registry = registry_;
        baseAsset = baseAsset_;
        priceRouter = priceRouter_;
        routerAllowed[priceRouter_] = true;
        emit RouterSet(priceRouter_, true);
        emit PriceRouterSet(priceRouter_);
        for (uint256 i; i < assets_.length; ++i) _track(assets_[i]);
    }

    // ═══════════════════════ operator (human policy layer) ═══════════════════════

    function setRouter(address router, bool allowed) external onlyOwner {
        routerAllowed[router] = allowed;
        emit RouterSet(router, allowed);
    }

    function setPriceRouter(address router) external onlyOwner {
        if (!routerAllowed[router]) revert RouterNotAllowed();
        priceRouter = router;
        emit PriceRouterSet(router);
    }

    function trackAsset(address asset) external onlyOwner {
        _track(asset);
    }

    function _track(address asset) internal {
        if (isTracked[asset] || asset == address(baseAsset)) return;
        if (_assets.length >= MAX_ASSETS) revert TooManyAssets();
        isTracked[asset] = true;
        _assets.push(asset);
        emit AssetTracked(asset);
    }

    function deposit(address token, uint256 amount) external {
        if (token != address(baseAsset) && !isTracked[token]) revert UntrackedAsset(token);
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(token, msg.sender, amount);
    }

    /// @notice Withdrawals are reserved to the human owner — agents can never extract capital.
    function withdraw(address token, address to, uint256 amount) external onlyOwner {
        IERC20(token).safeTransfer(to, amount);
        emit Withdrawn(token, to, amount);
    }

    // ═══════════════════════ execution ═══════════════════════

    function executeSwap(
        bytes32 mandateId,
        HspTypes.Intent calldata intent,
        address router,
        address[] calldata path,
        uint256 deadline
    ) external nonReentrant returns (uint256 amountOut) {
        if (!registry.hasRole(msg.sender, HspTypes.Role.Execution)) revert NotExecutionAgent();
        // (2)(3) reveal must open the approved commitment; marks mandate single-use
        governor.consumeApproval(mandateId, intent, msg.sender);

        HspTypes.RiskPolicy memory pol = governor.policy();
        uint256 notional = _preTradeChecks(intent, router, path, pol);
        amountOut = _swapExact(intent, router, path, deadline);
        uint256 navAfter = _postTradeChecks(pol, notional);

        bytes32 executionHash = keccak256(
            abi.encode(mandateId, intent.tokenIn, intent.tokenOut, intent.amountIn, amountOut, navAfter, block.number)
        );
        governor.recordExecution(mandateId, executionHash);
        emit SwapExecuted(mandateId, msg.sender, intent.tokenIn, intent.tokenOut, intent.amountIn, amountOut, notional, navAfter, executionHash);
    }

    /// @dev (4)(5)(6)(7): router/path allowlist, frequency, cooldown, position size, slippage floor.
    function _preTradeChecks(
        HspTypes.Intent calldata intent,
        address router,
        address[] calldata path,
        HspTypes.RiskPolicy memory pol
    ) internal returns (uint256 notional) {
        if (!routerAllowed[router]) revert RouterNotAllowed();
        uint256 n = path.length;
        if (n < 2 || path[0] != intent.tokenIn || path[n - 1] != intent.tokenOut) revert BadPath();
        for (uint256 i; i < n; ++i) {
            if (path[i] != address(baseAsset) && !isTracked[path[i]]) revert UntrackedAsset(path[i]);
        }

        _rollDay();
        if (tradesToday >= pol.maxTradesPerDay) revert TooManyTrades();
        if (lastTradeAt != 0 && block.timestamp < uint256(lastTradeAt) + pol.cooldownSeconds) {
            revert CooldownActive(uint256(lastTradeAt) + pol.cooldownSeconds);
        }

        notional = _valueInBase(intent.tokenIn, intent.amountIn);
        uint256 posLimit = (nav() * pol.maxPositionBps) / BPS;
        if (notional > posLimit) revert PositionTooLarge(notional, posLimit);

        uint256[] memory q = ISwapRouter(router).getAmountsOut(intent.amountIn, path);
        uint256 floor_ = (q[n - 1] * (BPS - pol.maxSlippageBps)) / BPS;
        if (intent.minAmountOut < floor_) revert SlippageTooLoose(intent.minAmountOut, floor_);
    }

    /// @dev (9): exact approval → swap → reset to zero, output measured by balance delta.
    function _swapExact(HspTypes.Intent calldata intent, address router, address[] calldata path, uint256 deadline)
        internal
        returns (uint256 amountOut)
    {
        IERC20 tIn = IERC20(intent.tokenIn);
        IERC20 tOut = IERC20(intent.tokenOut);
        uint256 outBefore = tOut.balanceOf(address(this));
        tIn.forceApprove(router, intent.amountIn);
        ISwapRouter(router).swapExactTokensForTokens(intent.amountIn, intent.minAmountOut, path, address(this), deadline);
        tIn.forceApprove(router, 0);
        if (tIn.allowance(address(this), router) != 0) revert ResidualAllowance();
        amountOut = tOut.balanceOf(address(this)) - outBefore;
        if (amountOut < intent.minAmountOut) revert InsufficientOutput(amountOut, intent.minAmountOut);
    }

    /// @dev (8): drawdown circuit breaker + accounting.
    function _postTradeChecks(HspTypes.RiskPolicy memory pol, uint256 notional) internal returns (uint256 navAfter) {
        navAfter = nav();
        uint256 ddFloor = (dayOpenNav * (BPS - pol.maxDailyDrawdownBps)) / BPS;
        if (navAfter < ddFloor) revert DrawdownBreached(navAfter, ddFloor);
        unchecked {
            tradesToday++;
            totalTrades++;
            totalVolumeBase += notional;
        }
        lastTradeAt = uint64(block.timestamp);
    }

    // ═══════════════════════ valuation ═══════════════════════

    /// @notice NAV in base-asset units: base balance + every tracked asset valued via priceRouter.
    /// @dev Production deployments should point priceRouter at a TWAP/oracle adapter to resist
    ///      single-block manipulation; the adapter just needs to expose getAmountsOut.
    function nav() public view returns (uint256 total) {
        total = baseAsset.balanceOf(address(this));
        uint256 len = _assets.length;
        for (uint256 i; i < len; ++i) {
            address a = _assets[i];
            uint256 bal = IERC20(a).balanceOf(address(this));
            if (bal != 0) total += _valueInBase(a, bal);
        }
    }

    function assets() external view returns (address[] memory) {
        return _assets;
    }

    function riskState()
        external
        view
        returns (uint256 nav_, uint256 dayOpenNav_, uint32 tradesToday_, uint64 lastTradeAt_, uint64 currentDay_)
    {
        return (nav(), dayOpenNav, tradesToday, lastTradeAt, currentDay);
    }

    function _valueInBase(address token, uint256 amount) internal view returns (uint256) {
        if (token == address(baseAsset) || amount == 0) return amount;
        address[] memory p = new address[](2);
        p[0] = token;
        p[1] = address(baseAsset);
        try ISwapRouter(priceRouter).getAmountsOut(amount, p) returns (uint256[] memory out) {
            return out[1];
        } catch {
            return 0; // unpriceable assets count as zero (conservative)
        }
    }

    function _rollDay() internal {
        uint64 day = uint64(block.timestamp / 1 days);
        if (day != currentDay) {
            currentDay = day;
            tradesToday = 0;
            uint256 open = nav();
            dayOpenNav = open;
            emit DayRolled(day, open);
        }
    }
}
