// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {CollateralVault} from "./CollateralVault.sol";
import {SettlementEngine} from "./SettlementEngine.sol";
import {PerpTypes} from "./types/PerpTypes.sol";

/// LP vault backing the market-making operator account (see ADR-0005).
/// Shares are priced at NAV = idle USDC held here + the operator account's
/// exchange equity (collateral + unrealized PnL, clamped at zero). Funds move
/// to the operator via CollateralVault.depositFor and come back when the
/// operator EOA calls CollateralVault.withdraw(amount, address(this)).
/// The operator account must hold nothing but vault funds or NAV is wrong.
contract MakerVault is ERC20, AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    /// Burned on the first deposit so share price cannot be inflated by a dust founder.
    uint256 public constant DEAD_SHARES = 1_000;
    address private constant DEAD_ADDRESS = address(0xdead);

    IERC20 public immutable asset;
    CollateralVault public immutable collateralVault;
    SettlementEngine public immutable engine;
    address public operator;
    bool public depositsPaused;

    error InvalidAddress();
    error InvalidAmount();
    error DepositsPaused();
    error VaultInsolvent();
    error InsufficientIdle();
    error OperatorStillFunded();

    event LiquidityDeposited(address indexed lp, uint256 amount, uint256 shares);
    event LiquidityWithdrawn(address indexed lp, uint256 shares, uint256 amount);
    event Allocated(address indexed operator, uint256 amount);
    event OperatorUpdated(address indexed previousOperator, address indexed newOperator);
    event DepositsPausedSet(bool paused);

    constructor(IERC20 asset_, CollateralVault collateralVault_, SettlementEngine engine_, address admin, address operator_)
        ERC20("Templars Maker Vault", "tMKR")
    {
        if (
            address(asset_) == address(0) || address(collateralVault_) == address(0) || address(engine_) == address(0)
                || admin == address(0) || operator_ == address(0)
        ) revert InvalidAddress();
        asset = asset_;
        collateralVault = collateralVault_;
        engine = engine_;
        operator = operator_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(OPERATOR_ROLE, operator_);
    }

    /// Shares use the asset's 6-decimal scale.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// Idle USDC plus operator exchange equity. Reverts while the oracle is
    /// stale (accountState needs a valid price) — deposits and withdrawals
    /// fail closed during oracle outages.
    function totalAssets() public view returns (uint256) {
        uint256 idle = asset.balanceOf(address(this));
        (,, int256 equity,,) = engine.accountState(operator);
        return equity > 0 ? idle + uint256(equity) : idle;
    }

    function deposit(uint256 amount, address receiver) external nonReentrant returns (uint256 shares) {
        if (depositsPaused) revert DepositsPaused();
        if (receiver == address(0)) revert InvalidAddress();
        if (amount == 0) revert InvalidAmount();
        uint256 supply = totalSupply();
        uint256 nav = totalAssets();
        if (supply == 0) {
            if (amount <= DEAD_SHARES) revert InvalidAmount();
            shares = amount - DEAD_SHARES;
            _mint(DEAD_ADDRESS, DEAD_SHARES);
        } else {
            if (nav == 0) revert VaultInsolvent();
            shares = (amount * supply) / nav;
            if (shares == 0) revert InvalidAmount();
        }
        asset.safeTransferFrom(msg.sender, address(this), amount);
        _mint(receiver, shares);
        emit LiquidityDeposited(receiver, amount, shares);
    }

    /// Pays out of idle balance only; if the operator has everything allocated
    /// the LP must wait for a recall (the bot keeps an idle buffer).
    function withdraw(uint256 shares, address receiver) external nonReentrant returns (uint256 amount) {
        if (receiver == address(0)) revert InvalidAddress();
        if (shares == 0) revert InvalidAmount();
        amount = (shares * totalAssets()) / totalSupply();
        if (amount == 0) revert InvalidAmount();
        _burn(msg.sender, shares);
        if (amount > asset.balanceOf(address(this))) revert InsufficientIdle();
        asset.safeTransfer(receiver, amount);
        emit LiquidityWithdrawn(msg.sender, shares, amount);
    }

    /// Moves idle USDC into the operator's exchange collateral.
    function allocate(uint256 amount) external nonReentrant onlyRole(OPERATOR_ROLE) {
        if (amount == 0) revert InvalidAmount();
        asset.forceApprove(address(collateralVault), amount);
        collateralVault.depositFor(operator, amount);
        emit Allocated(operator, amount);
    }

    /// Rotation requires the outgoing operator to have recalled everything,
    /// otherwise its exchange balance would silently leave the NAV.
    function setOperator(address newOperator) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newOperator == address(0)) revert InvalidAddress();
        (uint256 collateral, PerpTypes.Position memory position,,,) = engine.accountState(operator);
        if (collateral != 0 || position.size != 0) revert OperatorStillFunded();
        address previous = operator;
        _revokeRole(OPERATOR_ROLE, previous);
        _grantRole(OPERATOR_ROLE, newOperator);
        operator = newOperator;
        emit OperatorUpdated(previous, newOperator);
    }

    function setDepositsPaused(bool paused) external onlyRole(DEFAULT_ADMIN_ROLE) {
        depositsPaused = paused;
        emit DepositsPausedSet(paused);
    }

    /// Assets backing one whole share (1e6), for UI and monitoring.
    function sharePrice() external view returns (uint256) {
        uint256 supply = totalSupply();
        return supply == 0 ? PerpTypes.USDC_UNIT : (totalAssets() * PerpTypes.USDC_UNIT) / supply;
    }
}
