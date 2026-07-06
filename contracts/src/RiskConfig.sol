// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {PerpTypes} from "./types/PerpTypes.sol";

contract RiskConfig is AccessControl {
    bytes32 public constant RISK_ADMIN_ROLE = keccak256("RISK_ADMIN_ROLE");
    mapping(bytes32 => PerpTypes.MarketRiskConfig) private configs;

    error InvalidRiskConfig();
    error RiskConfigNotFound();
    event RiskConfigUpdated(bytes32 indexed marketId, PerpTypes.MarketRiskConfig config);

    constructor(address admin) {
        if (admin == address(0)) revert InvalidRiskConfig();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(RISK_ADMIN_ROLE, admin);
    }

    function setConfig(bytes32 marketId, PerpTypes.MarketRiskConfig calldata config)
        external
        onlyRole(RISK_ADMIN_ROLE)
    {
        if (
            marketId == bytes32(0) || config.initialMarginRate == 0 || config.initialMarginRate > PerpTypes.WAD
                || config.maintenanceMarginRate >= config.initialMarginRate || config.liquidationFeeRate > 1e17
                || config.maxOpenInterest == 0 || config.maxPositionSize == 0 || config.maxPriceDeviation > 2e17
                || config.maxOracleAge == 0 || config.maxFundingRate > 1e16 || config.minOrderNotional == 0
        ) revert InvalidRiskConfig();
        configs[marketId] = config;
        emit RiskConfigUpdated(marketId, config);
    }

    function getConfig(bytes32 marketId) external view returns (PerpTypes.MarketRiskConfig memory config) {
        config = configs[marketId];
        if (config.initialMarginRate == 0) revert RiskConfigNotFound();
    }
}
