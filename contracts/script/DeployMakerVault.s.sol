// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {CollateralVault} from "../src/CollateralVault.sol";
import {MakerVault} from "../src/MakerVault.sol";
import {SettlementEngine} from "../src/SettlementEngine.sol";

interface VmDeploy {
    function envAddress(string calldata name) external view returns (address);
    function startBroadcast() external;
    function stopBroadcast() external;
}

contract DeployMakerVault {
    VmDeploy private constant vm = VmDeploy(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant ARC_USDC = 0x3600000000000000000000000000000000000000;

    event MakerVaultDeployed(address makerVault, address operator, address admin);

    function run() external returns (MakerVault makerVault) {
        address admin = vm.envAddress("PROTOCOL_ADMIN_ADDRESS");
        address operator = vm.envAddress("MM_OPERATOR_ADDRESS");
        address collateralVault = vm.envAddress("COLLATERAL_VAULT_ADDRESS");
        address engine = vm.envAddress("SETTLEMENT_ENGINE_ADDRESS");
        require(
            admin != address(0) && operator != address(0) && collateralVault != address(0) && engine != address(0),
            "zero address"
        );

        vm.startBroadcast();
        makerVault =
            new MakerVault(IERC20(ARC_USDC), CollateralVault(collateralVault), SettlementEngine(engine), admin, operator);
        vm.stopBroadcast();
        emit MakerVaultDeployed(address(makerVault), operator, admin);
    }
}
