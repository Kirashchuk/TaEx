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
    address private operator = address(0x0E);

    MockUSDC private usdc;
    CollateralVault private vault;
    InsuranceFund private fund;
    MarketRegistry private registry;
    RiskConfig private risks;
    PositionLedger private ledger;
    TestnetOracleAdapter private oracle;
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
        engine = new SettlementEngine(
            address(this), address(this), address(this), address(this), BTC, vault, registry, risks, ledger, fund,
            new SignerRegistry()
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

        maker = new MakerVault(usdc, vault, engine, address(this), operator);
        usdc.mint(lpA, 1_000e6);
        usdc.mint(lpB, 1_000e6);
        vm.prank(lpA);
        usdc.approve(address(maker), type(uint256).max);
        vm.prank(lpB);
        usdc.approve(address(maker), type(uint256).max);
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

    function testAllocateMovesIdleToOperatorCollateralAndKeepsNav() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(operator);
        maker.allocate(80e6);
        assertEq(vault.collateralOf(operator), 80e6);
        assertEq(usdc.balanceOf(address(maker)), 20e6);
        assertEq(maker.totalAssets(), 100e6);
    }

    function testAllocateRequiresOperatorRole() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(lpA);
        vm.expectRevert();
        maker.allocate(10e6);
    }

    function testNavGrowsWithOperatorTradingProfit() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(operator);
        maker.allocate(100e6);
        // Trading profit lands as extra exchange collateral for the operator.
        usdc.mint(address(this), 25e6);
        usdc.approve(address(vault), 25e6);
        vault.depositFor(operator, 25e6);
        assertEq(maker.totalAssets(), 125e6);
        // lpB now pays a higher share price.
        vm.prank(lpB);
        uint256 shares = maker.deposit(50e6, lpB);
        assertEq(shares, (uint256(50e6) * 100e6) / 125e6);
    }

    function testNegativeOperatorEquityClampsNavToIdle() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(operator);
        maker.allocate(40e6);
        // Losing 1 BTC long entered at 50k while mark stays 50k: equity = 40 USDC.
        // Push entry above mark so unrealized loss exceeds collateral.
        ledger.grantRole(ledger.SETTLEMENT_ROLE(), address(this));
        ledger.setPosition(
            operator,
            BTC,
            PerpTypes.Position({size: 1e18, entryPrice: 51_000e18, realizedPnl: 0, lastFundingIndex: 0}),
            0
        );
        // equity = 40e6 - 1000e6 < 0 -> NAV counts idle only.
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
        vm.prank(operator);
        maker.allocate(90e6);
        vm.prank(lpA);
        vm.expectRevert(MakerVault.InsufficientIdle.selector);
        maker.withdraw(50e6, lpA);
    }

    function testOperatorRecallRestoresIdle() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(operator);
        maker.allocate(90e6);
        vm.prank(operator);
        vault.withdraw(90e6, address(maker));
        assertEq(usdc.balanceOf(address(maker)), 100e6);
        assertEq(maker.totalAssets(), 100e6);
        vm.prank(lpA);
        assertEq(maker.withdraw(50e6, lpA), 50e6);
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
        vm.prank(operator);
        maker.allocate(100e6);
        ledger.grantRole(ledger.SETTLEMENT_ROLE(), address(this));
        ledger.setPosition(
            operator,
            BTC,
            PerpTypes.Position({size: 1e18, entryPrice: 51_000e18, realizedPnl: 0, lastFundingIndex: 0}),
            0
        );
        assertEq(maker.totalAssets(), 0);
        vm.prank(lpB);
        vm.expectRevert(MakerVault.VaultInsolvent.selector);
        maker.deposit(50e6, lpB);
    }

    function testSetOperatorRequiresEmptyOperatorAccount() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.prank(operator);
        maker.allocate(10e6);
        vm.expectRevert(MakerVault.OperatorStillFunded.selector);
        maker.setOperator(address(0xF));
        vm.prank(operator);
        vault.withdraw(10e6, address(maker));
        maker.setOperator(address(0xF));
        assertEq(maker.operator(), address(0xF));
        assertTrue(maker.hasRole(maker.OPERATOR_ROLE(), address(0xF)));
        assertTrue(!maker.hasRole(maker.OPERATOR_ROLE(), operator));
    }

    function testTotalAssetsRevertsOnStaleOracle() public {
        vm.prank(lpA);
        maker.deposit(100e6, lpA);
        vm.warp(block.timestamp + 61);
        vm.expectRevert(SettlementEngine.OracleInvalid.selector);
        maker.totalAssets();
    }
}
