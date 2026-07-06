// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IWithdrawalRiskHook} from "./interfaces/IWithdrawalRiskHook.sol";

contract CollateralVault is AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant SETTLEMENT_ROLE = keccak256("SETTLEMENT_ROLE");
    IERC20 public immutable asset;
    IWithdrawalRiskHook public riskHook;
    uint256 public totalClaims;
    mapping(address => uint256) private collateral;

    error InvalidAddress();
    error InvalidAmount();
    error UnsupportedTokenBehavior();
    error InsufficientCollateral();
    error WithdrawalWouldBreachMargin();

    event Deposited(address indexed account, address indexed payer, uint256 amount);
    event Withdrawn(address indexed account, address indexed recipient, uint256 amount);
    event CollateralMoved(address indexed from, address indexed to, bytes32 indexed reason, uint256 amount);
    event RiskHookUpdated(address indexed riskHook);

    constructor(IERC20 asset_, address admin) {
        if (address(asset_) == address(0) || admin == address(0)) revert InvalidAddress();
        asset = asset_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    function setRiskHook(IWithdrawalRiskHook hook) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (address(hook) == address(0)) revert InvalidAddress();
        riskHook = hook;
        emit RiskHookUpdated(address(hook));
    }

    function deposit(uint256 amount) external {
        depositFor(msg.sender, amount);
    }

    function depositFor(address account, uint256 amount) public nonReentrant {
        if (account == address(0)) revert InvalidAddress();
        if (amount == 0) revert InvalidAmount();
        uint256 beforeBalance = asset.balanceOf(address(this));
        asset.safeTransferFrom(msg.sender, address(this), amount);
        if (asset.balanceOf(address(this)) - beforeBalance != amount) revert UnsupportedTokenBehavior();
        collateral[account] += amount;
        totalClaims += amount;
        emit Deposited(account, msg.sender, amount);
    }

    function withdraw(uint256 amount, address recipient) external nonReentrant {
        if (recipient == address(0)) revert InvalidAddress();
        uint256 current = collateral[msg.sender];
        if (amount == 0 || amount > current) revert InsufficientCollateral();
        uint256 afterCollateral = current - amount;
        if (address(riskHook) != address(0) && !riskHook.canWithdraw(msg.sender, afterCollateral)) {
            revert WithdrawalWouldBreachMargin();
        }
        collateral[msg.sender] = afterCollateral;
        totalClaims -= amount;
        asset.safeTransfer(recipient, amount);
        emit Withdrawn(msg.sender, recipient, amount);
    }

    function move(address from, address to, uint256 amount, bytes32 reason) external onlyRole(SETTLEMENT_ROLE) {
        if (from == address(0) || to == address(0)) revert InvalidAddress();
        if (amount == 0) return;
        if (collateral[from] < amount) revert InsufficientCollateral();
        collateral[from] -= amount;
        collateral[to] += amount;
        emit CollateralMoved(from, to, reason, amount);
    }

    function collateralOf(address account) external view returns (uint256) {
        return collateral[account];
    }

    function isSolvent() external view returns (bool) {
        return asset.balanceOf(address(this)) >= totalClaims;
    }
}
