// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IOracleAdapter} from "./interfaces/IOracleAdapter.sol";
import {PerpTypes} from "./types/PerpTypes.sol";
import {FixedPointMath} from "./libraries/FixedPointMath.sol";

contract TestnetOracleAdapter is AccessControl, IOracleAdapter {
    bytes32 public constant ORACLE_PUBLISHER_ROLE = keccak256("ORACLE_PUBLISHER_ROLE");

    struct PriceData {
        uint256 price;
        uint256 publishTime;
        uint256 confidence;
        uint256 sequence;
    }

    uint256 public immutable maxStepRate;
    mapping(bytes32 => PriceData) private prices;

    error InvalidPrice();
    error NonMonotonicPrice();
    error PriceStepTooLarge();

    event PricePublished(
        bytes32 indexed marketId, uint256 price, uint256 publishTime, uint256 confidence, uint256 sequence
    );

    constructor(address admin, address publisher, uint256 maxStepRate_) {
        if (admin == address(0) || publisher == address(0) || maxStepRate_ > 2e17) revert InvalidPrice();
        maxStepRate = maxStepRate_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ORACLE_PUBLISHER_ROLE, publisher);
    }

    function publish(bytes32 marketId, uint256 price, uint256 publishTime, uint256 confidence, uint256 sequence)
        external
        onlyRole(ORACLE_PUBLISHER_ROLE)
    {
        if (marketId == bytes32(0) || price == 0 || publishTime > block.timestamp || confidence > price) {
            revert InvalidPrice();
        }
        PriceData memory previous = prices[marketId];
        if (sequence <= previous.sequence || publishTime < previous.publishTime) revert NonMonotonicPrice();
        if (previous.price != 0) {
            uint256 step = Math.mulDiv(FixedPointMath.absDiff(price, previous.price), PerpTypes.WAD, previous.price);
            if (step > maxStepRate) revert PriceStepTooLarge();
        }
        prices[marketId] = PriceData(price, publishTime, confidence, sequence);
        emit PricePublished(marketId, price, publishTime, confidence, sequence);
    }

    function getPrice(bytes32 marketId)
        external
        view
        returns (uint256 price, uint256 publishTime, uint256 confidence, uint256 sequence)
    {
        PriceData memory data = prices[marketId];
        return (data.price, data.publishTime, data.confidence, data.sequence);
    }
}
