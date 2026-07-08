// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CollateralVault} from "../src/CollateralVault.sol";
import {InsuranceFund} from "../src/InsuranceFund.sol";
import {MarketRegistry} from "../src/MarketRegistry.sol";
import {PositionLedger} from "../src/PositionLedger.sol";
import {RiskConfig} from "../src/RiskConfig.sol";
import {SettlementEngine} from "../src/SettlementEngine.sol";
import {SignerRegistry} from "../src/SignerRegistry.sol";
import {TestnetOracleAdapter} from "../src/TestnetOracleAdapter.sol";
import {PerpTypes} from "../src/types/PerpTypes.sol";

interface VmDeploy {
    function envAddress(string calldata name) external view returns (address);
    function startBroadcast() external;
    function stopBroadcast() external;
}

contract DeployArcPerp {
    VmDeploy private constant vm = VmDeploy(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    bytes32 private constant BTC = bytes32("BTC-PERP");

    struct Deployment {
        CollateralVault vault;
        MarketRegistry registry;
        RiskConfig riskConfig;
        PositionLedger ledger;
        InsuranceFund insuranceFund;
        TestnetOracleAdapter oracle;
        SignerRegistry signerRegistry;
        SettlementEngine engine;
    }

    event DeploymentCompleted(
        address vault,
        address registry,
        address riskConfig,
        address ledger,
        address insuranceFund,
        address oracle,
        address engine
    );

    function run() external returns (Deployment memory deployment) {
        address deployer = vm.envAddress("DEPLOYER_ADDRESS");
        address finalAdmin = vm.envAddress("PROTOCOL_ADMIN_ADDRESS");
        address marketAdmin = vm.envAddress("MARKET_ADMIN_ADDRESS");
        address riskAdmin = vm.envAddress("RISK_ADMIN_ADDRESS");
        address relay = vm.envAddress("SETTLEMENT_RELAY_ADDRESS");
        address keeper = vm.envAddress("KEEPER_ADDRESS");
        address pauser = vm.envAddress("PAUSER_ADDRESS");
        address publisher = vm.envAddress("ORACLE_PUBLISHER_ADDRESS");

        require(
            deployer != address(0) && finalAdmin != address(0) && marketAdmin != address(0) && riskAdmin != address(0)
                && relay != address(0) && keeper != address(0) && pauser != address(0) && publisher != address(0),
            "zero role address"
        );
        vm.startBroadcast();

        deployment.vault = new CollateralVault(IERC20(ARC_USDC), deployer);
        deployment.registry = new MarketRegistry(deployer);
        deployment.riskConfig = new RiskConfig(deployer);
        deployment.ledger = new PositionLedger(deployer);
        deployment.insuranceFund = new InsuranceFund(deployment.vault, deployer);
        deployment.oracle = new TestnetOracleAdapter(deployer, publisher, 1e17);
        deployment.signerRegistry = new SignerRegistry();
        deployment.engine = new SettlementEngine(
            deployer,
            relay,
            keeper,
            pauser,
            BTC,
            deployment.vault,
            deployment.registry,
            deployment.riskConfig,
            deployment.ledger,
            deployment.insuranceFund,
            deployment.signerRegistry
        );

        deployment.vault.grantRole(deployment.vault.SETTLEMENT_ROLE(), address(deployment.insuranceFund));
        deployment.vault.setRiskHook(deployment.engine);
        deployment.ledger.grantRole(deployment.ledger.SETTLEMENT_ROLE(), address(deployment.engine));
        deployment.insuranceFund.grantRole(deployment.insuranceFund.SETTLEMENT_ROLE(), address(deployment.engine));

        deployment.registry
            .createMarket(
                BTC,
                MarketRegistry.Market({
                    oracleAdapter: address(deployment.oracle),
                    tickSize: 1e16,
                    lotSize: 1e14,
                    minNotional: 10e6,
                    active: true,
                    reduceOnly: false,
                    paused: false
                })
            );
        deployment.riskConfig
            .setConfig(
                BTC,
                PerpTypes.MarketRiskConfig({
                    initialMarginRate: 1e17,
                    maintenanceMarginRate: 6e16,
                    liquidationFeeRate: 5e15,
                    maxOpenInterest: 10e18,
                    maxPositionSize: 1e18,
                    maxPriceDeviation: 5e16,
                    maxOracleAge: 30,
                    maxFundingRate: 1e15,
                    minOrderNotional: 10e6
                })
            );
        if (publisher == deployer) {
            deployment.oracle.publish(BTC, 60_000e18, block.timestamp, 10e18, 1);
        }

        if (marketAdmin != deployer) {
            deployment.registry.grantRole(deployment.registry.MARKET_ADMIN_ROLE(), marketAdmin);
        }
        if (riskAdmin != deployer) {
            deployment.riskConfig.grantRole(deployment.riskConfig.RISK_ADMIN_ROLE(), riskAdmin);
        }
        if (finalAdmin != deployer) {
            _grantFinalAdmins(deployment, finalAdmin);
            _removeDeployerAdmins(deployment, deployer, marketAdmin, riskAdmin, publisher);
        }

        emit DeploymentCompleted(
            address(deployment.vault),
            address(deployment.registry),
            address(deployment.riskConfig),
            address(deployment.ledger),
            address(deployment.insuranceFund),
            address(deployment.oracle),
            address(deployment.engine)
        );
        vm.stopBroadcast();
    }

    function _grantFinalAdmins(Deployment memory d, address admin) private {
        d.vault.grantRole(d.vault.DEFAULT_ADMIN_ROLE(), admin);
        d.registry.grantRole(d.registry.DEFAULT_ADMIN_ROLE(), admin);
        d.riskConfig.grantRole(d.riskConfig.DEFAULT_ADMIN_ROLE(), admin);
        d.ledger.grantRole(d.ledger.DEFAULT_ADMIN_ROLE(), admin);
        d.insuranceFund.grantRole(d.insuranceFund.DEFAULT_ADMIN_ROLE(), admin);
        d.oracle.grantRole(d.oracle.DEFAULT_ADMIN_ROLE(), admin);
        d.engine.grantRole(d.engine.DEFAULT_ADMIN_ROLE(), admin);
    }

    function _removeDeployerAdmins(
        Deployment memory d,
        address deployer,
        address marketAdmin,
        address riskAdmin,
        address publisher
    ) private {
        d.vault.renounceRole(d.vault.DEFAULT_ADMIN_ROLE(), deployer);
        if (marketAdmin != deployer) d.registry.renounceRole(d.registry.MARKET_ADMIN_ROLE(), deployer);
        d.registry.renounceRole(d.registry.DEFAULT_ADMIN_ROLE(), deployer);
        if (riskAdmin != deployer) d.riskConfig.renounceRole(d.riskConfig.RISK_ADMIN_ROLE(), deployer);
        d.riskConfig.renounceRole(d.riskConfig.DEFAULT_ADMIN_ROLE(), deployer);
        d.ledger.renounceRole(d.ledger.DEFAULT_ADMIN_ROLE(), deployer);
        d.insuranceFund.renounceRole(d.insuranceFund.DEFAULT_ADMIN_ROLE(), deployer);
        if (publisher != deployer) d.oracle.renounceRole(d.oracle.ORACLE_PUBLISHER_ROLE(), deployer);
        d.oracle.renounceRole(d.oracle.DEFAULT_ADMIN_ROLE(), deployer);
        d.engine.renounceRole(d.engine.DEFAULT_ADMIN_ROLE(), deployer);
    }
}
