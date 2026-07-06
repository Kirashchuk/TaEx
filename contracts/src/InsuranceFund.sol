// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {CollateralVault} from "./CollateralVault.sol";
import {FixedPointMath} from "./libraries/FixedPointMath.sol";

contract InsuranceFund is AccessControl {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;
    using SafeCast for int256;

    bytes32 public constant SETTLEMENT_ROLE = keccak256("SETTLEMENT_ROLE");
    bytes32 private constant REASON_PNL = keccak256("PNL");
    bytes32 private constant REASON_FUNDING = keccak256("FUNDING");
    bytes32 private constant REASON_FEE = keccak256("FEE");
    bytes32 private constant REASON_LIQUIDATION = keccak256("LIQUIDATION");

    CollateralVault public immutable vault;
    IERC20 public immutable asset;
    uint256 public totalBadDebt;

    error InvalidAddress();
    event InsuranceFundSeeded(address indexed payer, uint256 amount);
    event InsuranceFundCashflow(address indexed account, bytes32 indexed reason, int256 accountDelta);
    event InsuranceDeficitRecorded(address indexed account, bytes32 indexed marketId, uint256 amount);

    constructor(CollateralVault vault_, address admin) {
        if (address(vault_) == address(0) || admin == address(0)) revert InvalidAddress();
        vault = vault_;
        asset = vault_.asset();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    function seed(uint256 amount) external {
        asset.safeTransferFrom(msg.sender, address(this), amount);
        asset.forceApprove(address(vault), amount);
        vault.depositFor(address(this), amount);
        emit InsuranceFundSeeded(msg.sender, amount);
    }

    function settlePnl(address account, int256 accountDelta) external onlyRole(SETTLEMENT_ROLE) {
        _settle(account, accountDelta, REASON_PNL);
    }

    function settleFunding(address account, int256 accountDelta) external onlyRole(SETTLEMENT_ROLE) {
        _settle(account, accountDelta, REASON_FUNDING);
    }

    function chargeFee(address account, uint256 amount) external onlyRole(SETTLEMENT_ROLE) {
        if (amount == 0) return;
        vault.move(account, address(this), amount, REASON_FEE);
        emit InsuranceFundCashflow(account, REASON_FEE, -amount.toInt256());
    }

    function settleLiquidationLoss(address account, bytes32 marketId, uint256 loss)
        external
        onlyRole(SETTLEMENT_ROLE)
        returns (uint256 deficit)
    {
        uint256 available = vault.collateralOf(account);
        uint256 paid = available < loss ? available : loss;
        if (paid != 0) vault.move(account, address(this), paid, REASON_LIQUIDATION);
        deficit = loss - paid;
        if (deficit != 0) {
            totalBadDebt += deficit;
            emit InsuranceDeficitRecorded(account, marketId, deficit);
        }
        emit InsuranceFundCashflow(account, REASON_LIQUIDATION, -paid.toInt256());
    }

    function reserve() external view returns (uint256) {
        return vault.collateralOf(address(this));
    }

    function _settle(address account, int256 accountDelta, bytes32 reason) private {
        if (accountDelta > 0) {
            vault.move(address(this), account, accountDelta.toUint256(), reason);
        } else if (accountDelta < 0) {
            vault.move(account, address(this), FixedPointMath.abs(accountDelta), reason);
        }
        emit InsuranceFundCashflow(account, reason, accountDelta);
    }
}
