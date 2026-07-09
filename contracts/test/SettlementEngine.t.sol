// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {CollateralVault} from "../src/CollateralVault.sol";
import {InsuranceFund} from "../src/InsuranceFund.sol";
import {MarketRegistry} from "../src/MarketRegistry.sol";
import {PositionLedger} from "../src/PositionLedger.sol";
import {RiskConfig} from "../src/RiskConfig.sol";
import {SettlementEngine} from "../src/SettlementEngine.sol";
import {SignerRegistry} from "../src/SignerRegistry.sol";
import {TestnetOracleAdapter} from "../src/TestnetOracleAdapter.sol";
import {PerpTypes} from "../src/types/PerpTypes.sol";
import {TestBase} from "./TestBase.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

contract SettlementEngineTest is TestBase {
    uint256 private constant ALICE_KEY = 0xA11CE;
    uint256 private constant BOB_KEY = 0xB0B;
    bytes32 private constant BTC = bytes32("BTC-PERP");
    uint256 private constant PRICE = 50_000e18;
    uint256 private constant ONE_BTC = 1e18;

    address private alice;
    address private bob;
    MockUSDC private usdc;
    CollateralVault private vault;
    InsuranceFund private fund;
    MarketRegistry private registry;
    RiskConfig private risks;
    PositionLedger private ledger;
    TestnetOracleAdapter private oracle;
    SignerRegistry private signers;
    SettlementEngine private engine;

    function setUp() public {
        vm.chainId(5_042_002);
        vm.warp(1_800_000_000);
        alice = vm.addr(ALICE_KEY);
        bob = vm.addr(BOB_KEY);
        usdc = new MockUSDC();
        vault = new CollateralVault(usdc, address(this));
        registry = new MarketRegistry(address(this));
        risks = new RiskConfig(address(this));
        ledger = new PositionLedger(address(this));
        fund = new InsuranceFund(vault, address(this));
        oracle = new TestnetOracleAdapter(address(this), address(this), 2e17);
        signers = new SignerRegistry();
        engine = new SettlementEngine(
            address(this),
            address(this),
            address(this),
            address(this),
            BTC,
            vault,
            registry,
            risks,
            ledger,
            fund,
            signers
        );

        vault.grantRole(vault.SETTLEMENT_ROLE(), address(fund));
        ledger.grantRole(ledger.SETTLEMENT_ROLE(), address(engine));
        fund.grantRole(fund.SETTLEMENT_ROLE(), address(engine));
        vault.setRiskHook(engine);

        registry.createMarket(
            BTC,
            MarketRegistry.Market({
                oracleAdapter: address(oracle),
                tickSize: 1e16,
                lotSize: 1e14,
                minNotional: 10e6,
                active: true,
                reduceOnly: false,
                paused: false
            })
        );
        risks.setConfig(
            BTC,
            PerpTypes.MarketRiskConfig({
                initialMarginRate: 1e17,
                maintenanceMarginRate: 5e16,
                liquidationFeeRate: 5e15,
                maxOpenInterest: 100e18,
                maxPositionSize: 10e18,
                maxPriceDeviation: 5e16,
                maxOracleAge: 60,
                maxFundingRate: 1e15,
                minOrderNotional: 10e6
            })
        );
        oracle.publish(BTC, PRICE, block.timestamp, 10e18, 1);

        _fundAndDeposit(alice, 10_000e6);
        _fundAndDeposit(bob, 10_000e6);
        usdc.mint(address(this), 100_000e6);
        usdc.approve(address(fund), type(uint256).max);
        fund.seed(100_000e6);
    }

    function testValidFillUpdatesBothPositionsAndPreservesVaultClaims() public {
        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,
            bytes memory makerSig,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(1, ONE_BTC, PRICE);

        engine.settleFill(fill, maker, makerSig, taker, takerSig);

        PerpTypes.Position memory alicePosition = ledger.getPosition(alice, BTC);
        PerpTypes.Position memory bobPosition = ledger.getPosition(bob, BTC);
        assertEq(alicePosition.size, int256(ONE_BTC));
        assertEq(bobPosition.size, -int256(ONE_BTC));
        assertEq(ledger.totalAbsoluteUserSize(BTC), 2 * ONE_BTC);
        assertTrue(vault.isSolvent());
        assertEq(usdc.balanceOf(address(vault)), vault.totalClaims());
    }

    function testReplayIsRejected() public {
        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,
            bytes memory makerSig,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(2, ONE_BTC, PRICE);
        engine.settleFill(fill, maker, makerSig, taker, takerSig);
        vm.expectRevert(SettlementEngine.FillReplay.selector);
        engine.settleFill(fill, maker, makerSig, taker, takerSig);
    }

    function testInvalidSignatureIsRejected() public {
        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(3, ONE_BTC, PRICE);
        bytes memory wrongSignature = _sign(BOB_KEY, engine.hashOrder(maker));
        vm.expectRevert(SettlementEngine.InvalidSignature.selector);
        engine.settleFill(fill, maker, wrongSignature, taker, takerSig);
    }

    function testMarginBreakingWithdrawalIsRejected() public {
        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,
            bytes memory makerSig,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(4, ONE_BTC, PRICE);
        engine.settleFill(fill, maker, makerSig, taker, takerSig);
        vm.prank(alice);
        vm.expectRevert(CollateralVault.WithdrawalWouldBreachMargin.selector);
        vault.withdraw(5_000e6, alice);
    }

    function testFundingEpochCannotBeAppliedTwice() public {
        engine.updateFunding(BTC, 10e18, 1);
        vm.expectRevert(SettlementEngine.FundingEpochInvalid.selector);
        engine.updateFunding(BTC, 20e18, 1);
    }

    function testControlledFullLiquidationRecordsDeficitAndSystemExposure() public {
        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,
            bytes memory makerSig,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(5, ONE_BTC, PRICE);
        engine.settleFill(fill, maker, makerSig, taker, takerSig);
        oracle.publish(BTC, 40_000e18, block.timestamp, 10e18, 2);

        engine.liquidate(alice, BTC, ONE_BTC);

        assertEq(ledger.getPosition(alice, BTC).size, 0);
        assertEq(ledger.systemExposure(BTC), int256(ONE_BTC));
        assertTrue(fund.totalBadDebt() > 0);
        assertTrue(vault.isSolvent());
    }

    function testPauseBlocksNewSettlement() public {
        engine.setPaused(true);
        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,
            bytes memory makerSig,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(6, ONE_BTC, PRICE);
        vm.expectRevert(SettlementEngine.MarketUnavailable.selector);
        engine.settleFill(fill, maker, makerSig, taker, takerSig);
    }

    function testUnauthorizedCallerCannotSettle() public {
        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,
            bytes memory makerSig,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(7, ONE_BTC, PRICE);
        vm.prank(alice);
        vm.expectRevert();
        engine.settleFill(fill, maker, makerSig, taker, takerSig);
    }

    function testStaleOracleBlocksSettlement() public {
        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,
            bytes memory makerSig,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(8, ONE_BTC, PRICE);
        vm.warp(block.timestamp + 61);
        vm.expectRevert(SettlementEngine.OracleInvalid.selector);
        engine.settleFill(fill, maker, makerSig, taker, takerSig);
    }

    function testMarketReduceOnlyRejectsRiskIncreasingFill() public {
        registry.setStatus(BTC, true, true, false);
        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,
            bytes memory makerSig,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(9, ONE_BTC, PRICE);
        vm.expectRevert(SettlementEngine.RiskLimitExceeded.selector);
        engine.settleFill(fill, maker, makerSig, taker, takerSig);
    }

    function testCancelledNonceCannotSettle() public {
        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,
            bytes memory makerSig,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(10, ONE_BTC, PRICE);
        vm.prank(alice);
        engine.cancelNonce(maker.nonce);
        vm.expectRevert(SettlementEngine.InvalidNonce.selector);
        engine.settleFill(fill, maker, makerSig, taker, takerSig);
    }

    function testSessionKeySignedOrderSettles() public {
        uint256 sessionKey = 0x5E55107;
        address sessionSigner = vm.addr(sessionKey);
        vm.prank(alice);
        signers.approveSigner(sessionSigner, block.timestamp + 7 days);

        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(11, ONE_BTC, PRICE);
        bytes memory sessionSig = _sign(sessionKey, engine.hashOrder(maker));
        engine.settleFill(fill, maker, sessionSig, taker, takerSig);
        assertEq(ledger.getPosition(alice, BTC).size, int256(ONE_BTC));
    }

    function testExpiredOrRevokedSessionKeyIsRejected() public {
        uint256 sessionKey = 0x5E55107;
        address sessionSigner = vm.addr(sessionKey);
        vm.prank(alice);
        signers.approveSigner(sessionSigner, block.timestamp + 1 hours);
        vm.prank(alice);
        signers.revokeSigner(sessionSigner);

        (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,,
            PerpTypes.Order memory taker,
            bytes memory takerSig
        ) = _signedFill(12, ONE_BTC, PRICE);
        bytes memory sessionSig = _sign(sessionKey, engine.hashOrder(maker));
        vm.expectRevert(SettlementEngine.InvalidSignature.selector);
        engine.settleFill(fill, maker, sessionSig, taker, takerSig);
    }

    function testSignerRegistryValidatesInputs() public {
        vm.expectRevert(SignerRegistry.InvalidSigner.selector);
        signers.approveSigner(address(0), block.timestamp + 1 days);
        vm.expectRevert(SignerRegistry.InvalidSigner.selector);
        signers.approveSigner(address(this), block.timestamp + 1 days);
        vm.expectRevert(SignerRegistry.InvalidExpiry.selector);
        signers.approveSigner(alice, block.timestamp);
        vm.expectRevert(SignerRegistry.InvalidExpiry.selector);
        signers.approveSigner(alice, block.timestamp + 31 days);
        // a delegation for someone else's account never validates this caller's orders
        signers.approveSigner(alice, block.timestamp + 7 days);
        assertTrue(signers.isApproved(address(this), alice));
        assertTrue(!signers.isApproved(alice, address(this)));
    }

    function _fundAndDeposit(address account, uint256 amount) private {
        usdc.mint(account, amount);
        vm.startPrank(account);
        usdc.approve(address(vault), amount);
        vault.deposit(amount);
        vm.stopPrank();
    }

    function _signedFill(uint256 sequence, uint256 quantity, uint256 price)
        private
        returns (
            PerpTypes.Fill memory fill,
            PerpTypes.Order memory maker,
            bytes memory makerSignature,
            PerpTypes.Order memory taker,
            bytes memory takerSignature
        )
    {
        maker = PerpTypes.Order({
            account: alice,
            marketId: BTC,
            quantity: int256(quantity),
            limitPrice: price,
            nonce: sequence * 2,
            expiry: block.timestamp + 1 hours,
            maxFeeRate: 5e14,
            reduceOnly: false,
            clientOrderId: bytes32(sequence * 2)
        });
        taker = PerpTypes.Order({
            account: bob,
            marketId: BTC,
            quantity: -int256(quantity),
            limitPrice: price,
            nonce: sequence * 2 + 1,
            expiry: block.timestamp + 1 hours,
            maxFeeRate: 5e14,
            reduceOnly: false,
            clientOrderId: bytes32(sequence * 2 + 1)
        });
        bytes32 makerHash = engine.hashOrder(maker);
        bytes32 takerHash = engine.hashOrder(taker);
        fill = PerpTypes.Fill({
            fillId: bytes32(0),
            marketId: BTC,
            makerOrderHash: makerHash,
            takerOrderHash: takerHash,
            price: price,
            quantity: quantity,
            makerFeeRate: 5e14,
            takerFeeRate: 5e14,
            matchSequence: sequence,
            deadline: block.timestamp + 1 hours
        });
        fill.fillId = engine.expectedFillId(fill);
        makerSignature = _sign(ALICE_KEY, makerHash);
        takerSignature = _sign(BOB_KEY, takerHash);
    }

    function _sign(uint256 privateKey, bytes32 digest) private returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privateKey, digest);
        return abi.encodePacked(r, s, v);
    }
}
