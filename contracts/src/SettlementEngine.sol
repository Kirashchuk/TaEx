// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {CollateralVault} from "./CollateralVault.sol";
import {InsuranceFund} from "./InsuranceFund.sol";
import {MarketRegistry} from "./MarketRegistry.sol";
import {PositionLedger} from "./PositionLedger.sol";
import {RiskConfig} from "./RiskConfig.sol";
import {SignerRegistry} from "./SignerRegistry.sol";
import {IOracleAdapter} from "./interfaces/IOracleAdapter.sol";
import {IWithdrawalRiskHook} from "./interfaces/IWithdrawalRiskHook.sol";
import {FixedPointMath} from "./libraries/FixedPointMath.sol";
import {PositionMath} from "./libraries/PositionMath.sol";
import {PerpTypes} from "./types/PerpTypes.sol";

contract SettlementEngine is AccessControl, EIP712, ReentrancyGuard, IWithdrawalRiskHook {
    using SafeCast for uint256;

    bytes32 public constant SETTLEMENT_RELAY_ROLE = keccak256("SETTLEMENT_RELAY_ROLE");
    bytes32 public constant KEEPER_ROLE = keccak256("KEEPER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    bytes32 public constant ORDER_TYPEHASH = keccak256(
        "Order(address account,bytes32 marketId,int256 quantity,uint256 limitPrice,uint256 nonce,uint256 expiry,uint256 maxFeeRate,bool reduceOnly,bytes32 clientOrderId)"
    );
    bytes32 private constant FILL_TYPEHASH = keccak256(
        "Fill(bytes32 marketId,bytes32 makerOrderHash,bytes32 takerOrderHash,uint256 price,uint256 quantity,uint256 makerFeeRate,uint256 takerFeeRate,uint256 matchSequence,uint256 deadline)"
    );

    CollateralVault public immutable vault;
    MarketRegistry public immutable registry;
    RiskConfig public immutable riskConfig;
    PositionLedger public immutable ledger;
    InsuranceFund public immutable insuranceFund;
    /// Session-key delegations for 1-click trading; orders may be signed by an
    /// approved delegate instead of the account itself. Withdrawals never use it.
    SignerRegistry public immutable signerRegistry;
    bytes32 public immutable primaryMarketId;

    bool public globallyPaused;
    mapping(bytes32 => uint256) public filledQuantity;
    mapping(bytes32 => bool) public consumedFill;
    mapping(address => mapping(uint256 => bool)) public cancelledNonce;
    mapping(address => uint256) public minValidNonce;
    mapping(bytes32 => int256) public fundingIndex;
    mapping(bytes32 => uint256) public fundingEpoch;

    error InvalidAddress();
    error InvalidOrder();
    error InvalidFill();
    error InvalidSignature();
    error InvalidNonce();
    error OrderExpired();
    error FillReplay();
    error MarketUnavailable();
    error RiskLimitExceeded();
    error OracleInvalid();
    error InsufficientMargin();
    error NotLiquidatable();
    error LiquidationTargetNotMet();
    error FundingEpochInvalid();

    event FillSettled(
        bytes32 indexed fillId,
        bytes32 indexed marketId,
        address indexed maker,
        address taker,
        uint256 price,
        uint256 quantity,
        uint256 makerFee,
        uint256 takerFee,
        uint256 matchSequence
    );
    event NonceCancelled(address indexed account, uint256 nonce);
    event MinimumNonceUpdated(address indexed account, uint256 minNonce);
    event FundingIndexUpdated(bytes32 indexed marketId, int256 previousIndex, int256 newIndex, uint256 epoch);
    event FundingApplied(address indexed account, bytes32 indexed marketId, int256 payment, int256 index);
    event LiquidationExecuted(
        address indexed account, bytes32 indexed marketId, uint256 quantity, uint256 price, uint256 deficit
    );
    event ProtocolPaused(bool paused);

    constructor(
        address admin,
        address relay,
        address keeper,
        address pauser,
        bytes32 primaryMarketId_,
        CollateralVault vault_,
        MarketRegistry registry_,
        RiskConfig riskConfig_,
        PositionLedger ledger_,
        InsuranceFund insuranceFund_,
        SignerRegistry signerRegistry_
    ) EIP712("Templars Exchange", "1") {
        if (
            admin == address(0) || relay == address(0) || keeper == address(0) || pauser == address(0)
                || primaryMarketId_ == bytes32(0) || address(vault_) == address(0) || address(registry_) == address(0)
                || address(riskConfig_) == address(0) || address(ledger_) == address(0)
                || address(insuranceFund_) == address(0) || address(signerRegistry_) == address(0)
        ) revert InvalidAddress();
        primaryMarketId = primaryMarketId_;
        vault = vault_;
        registry = registry_;
        riskConfig = riskConfig_;
        ledger = ledger_;
        insuranceFund = insuranceFund_;
        signerRegistry = signerRegistry_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(SETTLEMENT_RELAY_ROLE, relay);
        _grantRole(KEEPER_ROLE, keeper);
        _grantRole(PAUSER_ROLE, pauser);
    }

    function hashOrder(PerpTypes.Order calldata order) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    ORDER_TYPEHASH,
                    order.account,
                    order.marketId,
                    order.quantity,
                    order.limitPrice,
                    order.nonce,
                    order.expiry,
                    order.maxFeeRate,
                    order.reduceOnly,
                    order.clientOrderId
                )
            )
        );
    }

    function expectedFillId(PerpTypes.Fill calldata fill) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                FILL_TYPEHASH,
                fill.marketId,
                fill.makerOrderHash,
                fill.takerOrderHash,
                fill.price,
                fill.quantity,
                fill.makerFeeRate,
                fill.takerFeeRate,
                fill.matchSequence,
                fill.deadline
            )
        );
    }

    function settleFill(
        PerpTypes.Fill calldata fill,
        PerpTypes.Order calldata makerOrder,
        bytes calldata makerSignature,
        PerpTypes.Order calldata takerOrder,
        bytes calldata takerSignature
    ) external onlyRole(SETTLEMENT_RELAY_ROLE) nonReentrant {
        if (globallyPaused) revert MarketUnavailable();
        MarketRegistry.Market memory market = registry.getMarket(fill.marketId);
        if (!market.active || market.paused) revert MarketUnavailable();
        PerpTypes.MarketRiskConfig memory config = riskConfig.getConfig(fill.marketId);
        (uint256 markPrice,) = _validatedPrice(fill.marketId, market, config);

        bytes32 makerHash = hashOrder(makerOrder);
        bytes32 takerHash = hashOrder(takerOrder);
        if (
            fill.fillId != expectedFillId(fill) || fill.makerOrderHash != makerHash || fill.takerOrderHash != takerHash
                || makerOrder.marketId != fill.marketId || takerOrder.marketId != fill.marketId || fill.quantity == 0
                || fill.price == 0 || fill.deadline < block.timestamp || makerOrder.account == takerOrder.account
                || makerOrder.quantity == 0 || takerOrder.quantity == 0
                || FixedPointMath.sameSign(makerOrder.quantity, takerOrder.quantity)
        ) revert InvalidFill();
        if (consumedFill[fill.fillId]) revert FillReplay();
        if (fill.price % market.tickSize != 0 || fill.quantity % market.lotSize != 0) revert InvalidFill();
        if (
            FixedPointMath.notionalUp(fill.quantity, fill.price) < Math.max(market.minNotional, config.minOrderNotional)
        ) {
            revert InvalidFill();
        }
        uint256 deviation = Math.mulDiv(FixedPointMath.absDiff(fill.price, markPrice), PerpTypes.WAD, markPrice);
        if (deviation > config.maxPriceDeviation) revert OracleInvalid();

        _validateOrder(makerOrder, makerSignature, makerHash, fill.price, fill.quantity, fill.makerFeeRate);
        _validateOrder(takerOrder, takerSignature, takerHash, fill.price, fill.quantity, fill.takerFeeRate);

        consumedFill[fill.fillId] = true;
        filledQuantity[makerHash] += fill.quantity;
        filledQuantity[takerHash] += fill.quantity;

        int256 makerDelta = makerOrder.quantity > 0 ? fill.quantity.toInt256() : -fill.quantity.toInt256();
        int256 takerDelta = -makerDelta;
        if (market.reduceOnly || makerOrder.reduceOnly) {
            _validateReduction(makerOrder.account, fill.marketId, makerDelta);
        }
        if (market.reduceOnly || takerOrder.reduceOnly) {
            _validateReduction(takerOrder.account, fill.marketId, takerDelta);
        }
        uint256 makerFee =
            _applyFill(makerOrder.account, fill.marketId, makerDelta, fill.price, fill.makerFeeRate, markPrice, config);
        uint256 takerFee =
            _applyFill(takerOrder.account, fill.marketId, takerDelta, fill.price, fill.takerFeeRate, markPrice, config);

        if (ledger.totalAbsoluteUserSize(fill.marketId) / 2 > config.maxOpenInterest) revert RiskLimitExceeded();
        emit FillSettled(
            fill.fillId,
            fill.marketId,
            makerOrder.account,
            takerOrder.account,
            fill.price,
            fill.quantity,
            makerFee,
            takerFee,
            fill.matchSequence
        );
    }

    function cancelNonce(uint256 nonce) external {
        cancelledNonce[msg.sender][nonce] = true;
        emit NonceCancelled(msg.sender, nonce);
    }

    function cancelUpTo(uint256 newMinNonce) external {
        if (newMinNonce <= minValidNonce[msg.sender]) revert InvalidNonce();
        minValidNonce[msg.sender] = newMinNonce;
        emit MinimumNonceUpdated(msg.sender, newMinNonce);
    }

    function updateFunding(bytes32 marketId, int256 newFundingIndex, uint256 epoch) external onlyRole(KEEPER_ROLE) {
        if (epoch <= fundingEpoch[marketId]) revert FundingEpochInvalid();
        MarketRegistry.Market memory market = registry.getMarket(marketId);
        PerpTypes.MarketRiskConfig memory config = riskConfig.getConfig(marketId);
        (uint256 markPrice,) = _validatedPrice(marketId, market, config);
        int256 previous = fundingIndex[marketId];
        uint256 maxDelta = Math.mulDiv(markPrice, config.maxFundingRate, PerpTypes.WAD);
        if (FixedPointMath.abs(newFundingIndex - previous) > maxDelta) revert RiskLimitExceeded();
        fundingIndex[marketId] = newFundingIndex;
        fundingEpoch[marketId] = epoch;
        emit FundingIndexUpdated(marketId, previous, newFundingIndex, epoch);
    }

    function liquidate(address account, bytes32 marketId, uint256 quantity)
        external
        onlyRole(KEEPER_ROLE)
        nonReentrant
    {
        MarketRegistry.Market memory market = registry.getMarket(marketId);
        PerpTypes.MarketRiskConfig memory config = riskConfig.getConfig(marketId);
        (uint256 markPrice,) = _validatedPrice(marketId, market, config);
        PerpTypes.Position memory current = ledger.getPosition(account, marketId);
        if (current.size == 0 || quantity == 0 || quantity > FixedPointMath.abs(current.size)) revert InvalidFill();
        if (_equity(account, current, markPrice) >= _maintenance(current, markPrice, config).toInt256()) {
            revert NotLiquidatable();
        }

        (current,) = _applyFunding(account, marketId, current);
        int256 delta = current.size > 0 ? -quantity.toInt256() : quantity.toInt256();
        (PerpTypes.Position memory next, int256 pnl) = PositionMath.applyFill(current, delta, markPrice);
        uint256 deficit;
        if (pnl > 0) insuranceFund.settlePnl(account, pnl);
        else if (pnl < 0) deficit = insuranceFund.settleLiquidationLoss(account, marketId, FixedPointMath.abs(pnl));

        uint256 fee = FixedPointMath.mulDivUp(
            FixedPointMath.notionalUp(quantity, markPrice), config.liquidationFeeRate, PerpTypes.WAD
        );
        uint256 available = vault.collateralOf(account);
        fee = fee > available ? available : fee;
        if (fee != 0) insuranceFund.chargeFee(account, fee);
        next.lastFundingIndex = fundingIndex[marketId];
        ledger.setPosition(account, marketId, next, 0);
        ledger.addSystemExposure(marketId, -delta);

        if (next.size != 0 && _equity(account, next, markPrice) < _initial(next, markPrice, config).toInt256()) {
            revert LiquidationTargetNotMet();
        }
        emit LiquidationExecuted(account, marketId, quantity, markPrice, deficit);
    }

    function setPaused(bool paused) external onlyRole(PAUSER_ROLE) {
        globallyPaused = paused;
        emit ProtocolPaused(paused);
    }

    function canWithdraw(address account, uint256 collateralAfter) external view returns (bool) {
        if (msg.sender != address(vault)) return false;
        PerpTypes.Position memory position = ledger.getPosition(account, primaryMarketId);
        if (position.size == 0) return true;
        MarketRegistry.Market memory market = registry.getMarket(primaryMarketId);
        PerpTypes.MarketRiskConfig memory config = riskConfig.getConfig(primaryMarketId);
        (uint256 markPrice, bool valid) = _priceIfValid(primaryMarketId, market, config);
        if (!valid) return false;
        return
            _equityFromCollateral(collateralAfter, position, markPrice)
                >= _initial(position, markPrice, config).toInt256();
    }

    function accountState(address account)
        external
        view
        returns (
            uint256 collateral,
            PerpTypes.Position memory position,
            int256 equity,
            uint256 initialMargin,
            uint256 maintenanceMargin
        )
    {
        position = ledger.getPosition(account, primaryMarketId);
        collateral = vault.collateralOf(account);
        MarketRegistry.Market memory market = registry.getMarket(primaryMarketId);
        PerpTypes.MarketRiskConfig memory config = riskConfig.getConfig(primaryMarketId);
        (uint256 markPrice,) = _validatedPrice(primaryMarketId, market, config);
        equity = _equityFromCollateral(collateral, position, markPrice);
        initialMargin = _initial(position, markPrice, config);
        maintenanceMargin = _maintenance(position, markPrice, config);
    }

    function _validateOrder(
        PerpTypes.Order calldata order,
        bytes calldata signature,
        bytes32 orderHash,
        uint256 price,
        uint256 quantity,
        uint256 feeRate
    ) private view {
        if (order.account == address(0) || order.expiry < block.timestamp) revert OrderExpired();
        if (feeRate > order.maxFeeRate) revert InvalidOrder();
        if (order.nonce < minValidNonce[order.account] || cancelledNonce[order.account][order.nonce]) {
            revert InvalidNonce();
        }
        if (filledQuantity[orderHash] + quantity > FixedPointMath.abs(order.quantity)) revert InvalidOrder();
        if ((order.quantity > 0 && price > order.limitPrice) || (order.quantity < 0 && price < order.limitPrice)) {
            revert InvalidOrder();
        }
        address recovered = ECDSA.recover(orderHash, signature);
        if (recovered != order.account && !signerRegistry.isApproved(order.account, recovered)) {
            revert InvalidSignature();
        }
    }

    function _applyFill(
        address account,
        bytes32 marketId,
        int256 delta,
        uint256 price,
        uint256 feeRate,
        uint256 markPrice,
        PerpTypes.MarketRiskConfig memory config
    ) private returns (uint256 fee) {
        PerpTypes.Position memory current = ledger.getPosition(account, marketId);
        (current,) = _applyFunding(account, marketId, current);
        (PerpTypes.Position memory next, int256 pnl) = PositionMath.applyFill(current, delta, price);
        if (FixedPointMath.abs(next.size) > config.maxPositionSize) revert RiskLimitExceeded();

        if (pnl != 0) insuranceFund.settlePnl(account, pnl);
        fee = FixedPointMath.mulDivUp(
            FixedPointMath.notionalUp(FixedPointMath.abs(delta), price), feeRate, PerpTypes.WAD
        );
        if (fee != 0) insuranceFund.chargeFee(account, fee);
        next.lastFundingIndex = fundingIndex[marketId];
        ledger.setPosition(account, marketId, next, 0);

        bool flipped = current.size != 0 && next.size != 0 && !FixedPointMath.sameSign(current.size, next.size);
        bool riskIncreasing =
            current.size == 0 || flipped || FixedPointMath.abs(next.size) > FixedPointMath.abs(current.size);
        if (riskIncreasing && _equity(account, next, markPrice) < _initial(next, markPrice, config).toInt256()) {
            revert InsufficientMargin();
        }
    }

    function _validateReduction(address account, bytes32 marketId, int256 delta) private view {
        int256 currentSize = ledger.getPosition(account, marketId).size;
        int256 nextSize = currentSize + delta;
        bool reduced = FixedPointMath.abs(nextSize) <= FixedPointMath.abs(currentSize)
            && (nextSize == 0 || FixedPointMath.sameSign(currentSize, nextSize));
        if (!reduced) revert RiskLimitExceeded();
    }

    function _applyFunding(address account, bytes32 marketId, PerpTypes.Position memory position)
        private
        returns (PerpTypes.Position memory, int256 payment)
    {
        int256 index = fundingIndex[marketId];
        int256 raw = FixedPointMath.signedBaseIndexPnl(position.size, index - position.lastFundingIndex);
        payment = -raw;
        if (payment != 0) insuranceFund.settleFunding(account, payment);
        position.lastFundingIndex = index;
        ledger.setPosition(account, marketId, position, payment);
        emit FundingApplied(account, marketId, payment, index);
        return (position, payment);
    }

    function _validatedPrice(
        bytes32 marketId,
        MarketRegistry.Market memory market,
        PerpTypes.MarketRiskConfig memory config
    ) private view returns (uint256 price, uint256 sequence) {
        bool valid;
        (price, valid, sequence) = _priceValidity(marketId, market, config);
        if (!valid) revert OracleInvalid();
    }

    function _priceIfValid(
        bytes32 marketId,
        MarketRegistry.Market memory market,
        PerpTypes.MarketRiskConfig memory config
    ) private view returns (uint256 price, bool valid) {
        (price, valid,) = _priceValidity(marketId, market, config);
    }

    function _priceValidity(
        bytes32 marketId,
        MarketRegistry.Market memory market,
        PerpTypes.MarketRiskConfig memory config
    ) private view returns (uint256 price, bool valid, uint256 sequence) {
        uint256 publishTime;
        uint256 confidence;
        (price, publishTime, confidence, sequence) = IOracleAdapter(market.oracleAdapter).getPrice(marketId);
        valid = price != 0 && publishTime <= block.timestamp && block.timestamp - publishTime <= config.maxOracleAge
            && Math.mulDiv(confidence, PerpTypes.WAD, price) <= config.maxPriceDeviation;
    }

    function _equity(address account, PerpTypes.Position memory position, uint256 markPrice)
        private
        view
        returns (int256)
    {
        return _equityFromCollateral(vault.collateralOf(account), position, markPrice);
    }

    function _equityFromCollateral(uint256 collateral, PerpTypes.Position memory position, uint256 markPrice)
        private
        pure
        returns (int256)
    {
        return collateral.toInt256() + FixedPointMath.signedPricePnl(position.size, position.entryPrice, markPrice);
    }

    function _initial(PerpTypes.Position memory position, uint256 markPrice, PerpTypes.MarketRiskConfig memory config)
        private
        pure
        returns (uint256)
    {
        return FixedPointMath.marginUp(FixedPointMath.abs(position.size), markPrice, config.initialMarginRate);
    }

    function _maintenance(
        PerpTypes.Position memory position,
        uint256 markPrice,
        PerpTypes.MarketRiskConfig memory config
    ) private pure returns (uint256) {
        return FixedPointMath.marginUp(FixedPointMath.abs(position.size), markPrice, config.maintenanceMarginRate);
    }
}
