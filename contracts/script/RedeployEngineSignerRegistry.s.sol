// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {CollateralVault} from "../src/CollateralVault.sol";
import {InsuranceFund} from "../src/InsuranceFund.sol";
import {MarketRegistry} from "../src/MarketRegistry.sol";
import {PositionLedger} from "../src/PositionLedger.sol";
import {RiskConfig} from "../src/RiskConfig.sol";
import {SettlementEngine} from "../src/SettlementEngine.sol";
import {SignerRegistry} from "../src/SignerRegistry.sol";

interface VmDeploy {
    function envAddress(string calldata name) external view returns (address);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// @notice Phase 4 (1-click trading): deploys SignerRegistry plus a new SettlementEngine
/// wired to the EXISTING vault/registry/riskConfig/ledger/insuranceFund, then moves the
/// settlement roles and the vault risk hook from the old engine to the new one.
/// Run with the deployer key (holds DEFAULT_ADMIN_ROLE everywhere on this testnet).
contract RedeployEngineSignerRegistry {
    VmDeploy private constant vm = VmDeploy(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant BTC = bytes32("BTC-PERP");

    event EngineRedeployed(address signerRegistry, address newEngine, address oldEngine);

    function run() external returns (address signerRegistryAddress, address engineAddress) {
        CollateralVault vault = CollateralVault(vm.envAddress("COLLATERAL_VAULT_ADDRESS"));
        MarketRegistry registry = MarketRegistry(vm.envAddress("MARKET_REGISTRY_ADDRESS"));
        RiskConfig riskConfig = RiskConfig(vm.envAddress("RISK_CONFIG_ADDRESS"));
        PositionLedger ledger = PositionLedger(vm.envAddress("POSITION_LEDGER_ADDRESS"));
        InsuranceFund insuranceFund = InsuranceFund(vm.envAddress("INSURANCE_FUND_ADDRESS"));
        SettlementEngine oldEngine = SettlementEngine(vm.envAddress("SETTLEMENT_ENGINE_ADDRESS"));
        address admin = vm.envAddress("DEPLOYER_ADDRESS");
        address relay = vm.envAddress("SETTLEMENT_RELAY_ADDRESS");
        address keeper = vm.envAddress("KEEPER_ADDRESS");
        address pauser = vm.envAddress("PAUSER_ADDRESS");

        vm.startBroadcast();

        SignerRegistry signerRegistry = new SignerRegistry();
        SettlementEngine engine = new SettlementEngine(
            admin, relay, keeper, pauser, BTC, vault, registry, riskConfig, ledger, insuranceFund, signerRegistry
        );

        ledger.grantRole(ledger.SETTLEMENT_ROLE(), address(engine));
        insuranceFund.grantRole(insuranceFund.SETTLEMENT_ROLE(), address(engine));
        vault.setRiskHook(engine);
        // the old engine must not keep settlement powers after the cut-over
        ledger.revokeRole(ledger.SETTLEMENT_ROLE(), address(oldEngine));
        insuranceFund.revokeRole(insuranceFund.SETTLEMENT_ROLE(), address(oldEngine));

        vm.stopBroadcast();

        emit EngineRedeployed(address(signerRegistry), address(engine), address(oldEngine));
        return (address(signerRegistry), address(engine));
    }
}
