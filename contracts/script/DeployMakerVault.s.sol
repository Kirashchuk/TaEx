// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CollateralVault} from "../src/CollateralVault.sol";
import {MakerVault} from "../src/MakerVault.sol";
import {SettlementEngine} from "../src/SettlementEngine.sol";
import {SignerRegistry} from "../src/SignerRegistry.sol";

interface VmDeploy {
    function envAddress(string calldata name) external view returns (address);
    function startBroadcast() external;
    function stopBroadcast() external;
}

contract DeployMakerVault {
    VmDeploy private constant vm = VmDeploy(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant ARC_USDC = 0x3600000000000000000000000000000000000000;

    event MakerVaultDeployed(address makerVault, address admin, address manager);

    function run() external returns (MakerVault makerVault) {
        address admin = vm.envAddress("PROTOCOL_ADMIN_ADDRESS");
        // The manager runs treasury ops (allocate/deallocate) and manages the bot's
        // session key. On testnet this is the protocol admin unless MM_MANAGER_ADDRESS is set.
        address manager = vm.envAddress("MM_MANAGER_ADDRESS");
        address collateralVault = vm.envAddress("COLLATERAL_VAULT_ADDRESS");
        address engine = vm.envAddress("SETTLEMENT_ENGINE_ADDRESS");
        address signerRegistry = vm.envAddress("SIGNER_REGISTRY_ADDRESS");
        require(
            admin != address(0) && manager != address(0) && collateralVault != address(0) && engine != address(0)
                && signerRegistry != address(0),
            "zero address"
        );

        vm.startBroadcast();
        makerVault = new MakerVault(
            IERC20(ARC_USDC),
            CollateralVault(collateralVault),
            SettlementEngine(engine),
            SignerRegistry(signerRegistry),
            admin,
            manager
        );
        vm.stopBroadcast();
        emit MakerVaultDeployed(address(makerVault), admin, manager);
    }
}
