// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {CollateralVault} from "../src/CollateralVault.sol";
import {TestBase} from "./TestBase.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

contract VaultHandler {
    MockUSDC private immutable usdc;
    CollateralVault private immutable vault;

    constructor(MockUSDC usdc_, CollateralVault vault_) {
        usdc = usdc_;
        vault = vault_;
        usdc.approve(address(vault_), type(uint256).max);
    }

    function deposit(uint96 raw) external {
        uint256 amount = uint256(raw % 1_000_000e6) + 1;
        usdc.mint(address(this), amount);
        vault.deposit(amount);
    }

    function withdraw(uint96 raw) external {
        uint256 balance = vault.collateralOf(address(this));
        if (balance == 0) return;
        uint256 amount = uint256(raw) % balance + 1;
        vault.withdraw(amount, address(this));
    }
}

contract CollateralVaultInvariantTest is TestBase {
    MockUSDC private usdc;
    CollateralVault private vault;
    address[] private targets;

    function setUp() public {
        usdc = new MockUSDC();
        vault = new CollateralVault(usdc, address(this));
        VaultHandler handler = new VaultHandler(usdc, vault);
        targets.push(address(handler));
    }

    function targetContracts() external view returns (address[] memory) {
        return targets;
    }

    function invariantAssetsAlwaysCoverRecognizedClaims() public view {
        assertTrue(vault.isSolvent());
        assertTrue(usdc.balanceOf(address(vault)) >= vault.totalClaims());
    }
}
