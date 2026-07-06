// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

interface IWithdrawalRiskHook {
    function canWithdraw(address account, uint256 collateralAfter) external view returns (bool);
}

