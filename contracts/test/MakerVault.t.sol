// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {CollateralVault} from "../src/CollateralVault.sol";
import {InsuranceFund} from "../src/InsuranceFund.sol";
import {MakerVault} from "../src/MakerVault.sol";
import {MarketRegistry} from "../src/MarketRegistry.sol";
import {PositionLedger} from "../src/PositionLedger.sol";
import {RiskConfig} from "../src/RiskConfig.sol";
import {SettlementEngine} from "../src/SettlementEngine.sol";
import {SignerRegistry} from "../src/SignerRegistry.sol";
import {TestnetOracleAdapter} from "../src/TestnetOracleAdapter.sol";
import {PerpTypes} from "../src/types/PerpTypes.sol";
import {TestBase} from "./TestBase.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

contract MakerVaultTest is TestBase {
    bytes32 private constant BTC = bytes32("BTC-PERP");
    uint256 private constant PRICE = 50_000e18;
    uint256 private constant DEAD = 1_000;

    address private lpA = address(0xA);
    address private lpB = address(0xB);
    address private manager = address(0x0E);
    address private botSigner = address(0x0B0B);

    MockUSDC private usdc;
    CollateralVault private vault;
    InsuranceFund private fund;
    MarketRegistry private registry;
    RiskConfig private risks;
    PositionLedger private ledger;
    TestnetOracleAdapter private oracle;
    SignerRegistry private signers;
    SettlementEngine private engine;
    MakerVault private maker;

    function setUp() public {
        vm.chainId(5_042_002);
        vm.warp(1_800_000_000);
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

        maker = new MakerVault(usdc, vault, engine, signers, address(this), manager);
        usdc.mint(lpA, 1_000e6);
        usdc.mint(lpB, 1_000e6);
        vm.prank(lpA);
        usdc.approve(address(maker), type(uint256).max);
        vm.prank(lpB);
        usdc.approve(address(maker), type(uint256).max);
    }

    // Force a position onto the vault's own exchange account (the vault is the trader).
    function _setVaultPosition(int256 size, uint256 entry) private {
        ledger.grantRole(ledger.SETTLEMENT_ROLE(), address(this));
        ledger.setPosition(
            address(maker),
            BTC,
            PerpTypes.Position({size: size, entryPrice: entry, realizedPnl: 0, lastFundingIndex: 0}),
            0
        );
    }

    function testFirstDepositMintsSharesMinusDeadShares() public {
        vm.prank(lpA);
        uint256 shares = maker.deposit(100e6, lpA);
        assertEq(shares, 100e6 - DEAD);
        assertEq(maker.balanceOf(lpA), 100e6 - DEAD);
        assertEq(maker.totalSupply(), 100e6);
        assertEq(maker.totalAssets(), 100e6);
        assertEq(maker.sharePrice(), 1e6);
    }

    function testSecondDepositMintsProRata() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(lpB);
        uint256 shares = maker.deposit(50e6, lpB);
        assertEq(shares, 50e6);
        assertEq(maker.totalAssets(), 150e6);
    }

    function testAllocateMovesIdleToVaultCollateralAndKeepsNav() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(manager);
        maker.allocate(80e6);
        assertEq(vault.collateralOf(address(maker)), 80e6);
        assertEq(usdc.balanceOf(address(maker)), 20e6);
        assertEq(maker.totalAssets(), 100e6);
    }

    function testAllocateRequiresManagerRole() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(lpA);
        vm.expectRevert();
        maker.allocate(10e6);
    }

    function testDeallocateReturnsCollateralToIdle() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(manager);
        maker.allocate(80e6);
        vm.prank(manager);
        maker.deallocate(50e6);
        assertEq(vault.collateralOf(address(maker)), 30e6);
        assertEq(usdc.balanceOf(address(maker)), 70e6);
        assertEq(maker.totalAssets(), 100e6);
    }

    function testNavGrowsWithVaultTradingProfit() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(manager);
        maker.allocate(100e6);
        // Trading profit lands as extra exchange collateral for the vault account.
        usdc.mint(address(this), 25e6);
        usdc.approve(address(vault), 25e6);
        vault.depositFor(address(maker), 25e6);
        assertEq(maker.totalAssets(), 125e6);
        vm.prank(lpB);
        uint256 shares = maker.deposit(50e6, lpB);
        assertEq(shares, (uint256(50e6) * 100e6) / 125e6);
    }

    function testNegativeVaultEquityClampsNavToIdle() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(manager);
        maker.allocate(40e6);
        // Long 1 BTC entered at 51k while mark is 50k: unrealized loss 1000 USDC > 40 collateral.
        _setVaultPosition(1e18, 51_000e18);
        assertEq(maker.totalAssets(), 60e6);
    }

    function testWithdrawPaysProRataFromIdle() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(lpA);
        uint256 amount = maker.withdraw(50e6, lpA);
        assertEq(amount, 50e6);
        assertEq(usdc.balanceOf(lpA), 950e6);
        assertEq(maker.totalSupply(), 50e6);
    }

    function testWithdrawRevertsWhenIdleInsufficient() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(manager);
        maker.allocate(90e6);
        vm.prank(lpA);
        vm.expectRevert(MakerVault.InsufficientIdle.selector);
        maker.withdraw(50e6, lpA);
    }

    function testDepositsPausedBlocksDeposit() public {
        maker.setDepositsPaused(true);
        vm.prank(lpA);
        vm.expectRevert(MakerVault.DepositsPaused.selector);
        maker.deposit(100e6, lpA);
    }

    function testDepositBrickedWhenNavZeroWithSupply() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(manager);
        maker.allocate(100e6);
        _setVaultPosition(1e18, 51_000e18);
        assertEq(maker.totalAssets(), 0);
        vm.prank(lpB);
        vm.expectRevert(MakerVault.VaultInsolvent.selector);
        maker.deposit(50e6, lpB);
    }

    function testApproveAndRevokeSessionSigner() public {
        uint256 expiry = block.timestamp + 7 days;
        vm.prank(manager);
        maker.approveSessionSigner(botSigner, expiry);
        assertEq(maker.sessionSigner(), botSigner);
        assertTrue(signers.isApproved(address(maker), botSigner));
        // The engine treats a vault order signed by the session key as authorized.
        assertTrue(engine.signerRegistry().isApproved(address(maker), botSigner));

        vm.prank(manager);
        maker.revokeSessionSigner(botSigner);
        assertEq(maker.sessionSigner(), address(0));
        assertTrue(!signers.isApproved(address(maker), botSigner));
    }

    function testApproveSessionSignerRequiresManagerRole() public {
        vm.prank(lpA);
        vm.expectRevert();
        maker.approveSessionSigner(botSigner, block.timestamp + 1 days);
    }

    function testTotalAssetsRevertsOnStaleOracle() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.warp(block.timestamp + 61);
        vm.expectRevert(SettlementEngine.OracleInvalid.selector);
        maker.totalAssets();
    }
}
