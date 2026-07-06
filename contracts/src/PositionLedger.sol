// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {PerpTypes} from "./types/PerpTypes.sol";
import {FixedPointMath} from "./libraries/FixedPointMath.sol";

contract PositionLedger is AccessControl {
    bytes32 public constant SETTLEMENT_ROLE = keccak256("SETTLEMENT_ROLE");
    mapping(address => mapping(bytes32 => PerpTypes.Position)) private positions;
    mapping(bytes32 => uint256) public totalAbsoluteUserSize;
    mapping(bytes32 => int256) public systemExposure;

    error InvalidAddress();
    event PositionUpdated(
        address indexed account,
        bytes32 indexed marketId,
        int256 size,
        uint256 entryPrice,
        int256 realizedPnl,
        int256 fundingPayment
    );
    event SystemExposureUpdated(bytes32 indexed marketId, int256 exposure);

    constructor(address admin) {
        if (admin == address(0)) revert InvalidAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    function setPosition(address account, bytes32 marketId, PerpTypes.Position calldata next, int256 fundingPayment)
        external
        onlyRole(SETTLEMENT_ROLE)
    {
        PerpTypes.Position storage current = positions[account][marketId];
        totalAbsoluteUserSize[marketId] =
            totalAbsoluteUserSize[marketId] - FixedPointMath.abs(current.size) + FixedPointMath.abs(next.size);
        current.size = next.size;
        current.entryPrice = next.entryPrice;
        current.realizedPnl = next.realizedPnl;
        current.lastFundingIndex = next.lastFundingIndex;
        emit PositionUpdated(account, marketId, next.size, next.entryPrice, next.realizedPnl, fundingPayment);
    }

    function addSystemExposure(bytes32 marketId, int256 delta) external onlyRole(SETTLEMENT_ROLE) {
        systemExposure[marketId] += delta;
        emit SystemExposureUpdated(marketId, systemExposure[marketId]);
    }

    function getPosition(address account, bytes32 marketId) external view returns (PerpTypes.Position memory) {
        return positions[account][marketId];
    }
}
