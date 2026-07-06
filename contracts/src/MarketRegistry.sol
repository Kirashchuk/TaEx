// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

contract MarketRegistry is AccessControl {
    bytes32 public constant MARKET_ADMIN_ROLE = keccak256("MARKET_ADMIN_ROLE");

    struct Market {
        address oracleAdapter;
        uint256 tickSize;
        uint256 lotSize;
        uint256 minNotional;
        bool active;
        bool reduceOnly;
        bool paused;
    }

    mapping(bytes32 => Market) private markets;

    error MarketAlreadyExists();
    error MarketNotFound();
    error InvalidMarket();

    event MarketCreated(bytes32 indexed marketId, address indexed oracleAdapter);
    event MarketStatusChanged(bytes32 indexed marketId, bool active, bool reduceOnly, bool paused);

    constructor(address admin) {
        if (admin == address(0)) revert InvalidMarket();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(MARKET_ADMIN_ROLE, admin);
    }

    function createMarket(bytes32 marketId, Market calldata market) external onlyRole(MARKET_ADMIN_ROLE) {
        if (markets[marketId].oracleAdapter != address(0)) revert MarketAlreadyExists();
        if (
            marketId == bytes32(0) || market.oracleAdapter == address(0) || market.tickSize == 0 || market.lotSize == 0
                || market.minNotional == 0
        ) revert InvalidMarket();
        markets[marketId] = market;
        emit MarketCreated(marketId, market.oracleAdapter);
        emit MarketStatusChanged(marketId, market.active, market.reduceOnly, market.paused);
    }

    function setStatus(bytes32 marketId, bool active, bool reduceOnly, bool paused)
        external
        onlyRole(MARKET_ADMIN_ROLE)
    {
        Market storage market = markets[marketId];
        if (market.oracleAdapter == address(0)) revert MarketNotFound();
        market.active = active;
        market.reduceOnly = reduceOnly;
        market.paused = paused;
        emit MarketStatusChanged(marketId, active, reduceOnly, paused);
    }

    function getMarket(bytes32 marketId) external view returns (Market memory market) {
        market = markets[marketId];
        if (market.oracleAdapter == address(0)) revert MarketNotFound();
    }
}
