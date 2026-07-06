// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

library PerpTypes {
    uint256 internal constant USDC_UNIT = 1e6;
    uint256 internal constant WAD = 1e18;
    uint256 internal constant NOTIONAL_SCALE = 1e30;

    struct Order {
        address account;
        bytes32 marketId;
        int256 quantity;
        uint256 limitPrice;
        uint256 nonce;
        uint256 expiry;
        uint256 maxFeeRate;
        bool reduceOnly;
        bytes32 clientOrderId;
    }

    struct Fill {
        bytes32 fillId;
        bytes32 marketId;
        bytes32 makerOrderHash;
        bytes32 takerOrderHash;
        uint256 price;
        uint256 quantity;
        uint256 makerFeeRate;
        uint256 takerFeeRate;
        uint256 matchSequence;
        uint256 deadline;
    }

    struct Position {
        int256 size;
        uint256 entryPrice;
        int256 realizedPnl;
        int256 lastFundingIndex;
    }

    struct MarketRiskConfig {
        uint256 initialMarginRate;
        uint256 maintenanceMarginRate;
        uint256 liquidationFeeRate;
        uint256 maxOpenInterest;
        uint256 maxPositionSize;
        uint256 maxPriceDeviation;
        uint256 maxOracleAge;
        uint256 maxFundingRate;
        uint256 minOrderNotional;
    }
}

