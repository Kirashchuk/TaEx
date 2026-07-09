// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {CollateralVault} from "./CollateralVault.sol";
import {SettlementEngine} from "./SettlementEngine.sol";
import {SignerRegistry} from "./SignerRegistry.sol";
import {PerpTypes} from "./types/PerpTypes.sol";

/// LP vault backing an automated market-maker (ADR-0005, v2 self-custody).
///
/// The vault contract is itself the exchange trading account: LP deposits are held
/// as ERC20 shares, `allocate` moves idle USDC into the vault's OWN exchange
/// collateral, and the market-making bot signs orders on the vault's behalf using a
/// session key delegated through SignerRegistry. That key can sign orders but cannot
/// move funds — withdrawals only ever leave via `withdraw` (LPs, pro-rata from idle)
/// or `deallocate` (manager, exchange collateral back to idle). A compromised session
/// key can trade the margin until revoked, but custody never leaves the vault.
///
/// NAV = idle USDC + max(0, the vault account's exchange equity), read from
/// SettlementEngine.accountState(address(this)); it reverts while the oracle is stale,
/// so deposits and withdrawals fail closed during oracle outages.
contract MakerVault is ERC20, AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// Treasury + session-key management (allocate/deallocate, approve/revoke signers).
    bytes32 public constant MANAGER_ROLE = keccak256("MANAGER_ROLE");
    /// Burned on the first deposit so share price cannot be inflated by a dust founder.
    uint256 public constant DEAD_SHARES = 1_000;
    address private constant DEAD_ADDRESS = address(0xdead);

    IERC20 public immutable asset;
    CollateralVault public immutable collateralVault;
    SettlementEngine public immutable engine;
    SignerRegistry public immutable signerRegistry;
    /// Latest session signer approved by the vault, for monitoring (not authoritative;
    /// SignerRegistry is the source of truth).
    address public sessionSigner;
    bool public depositsPaused;

    error InvalidAddress();
    error InvalidAmount();
    error DepositsPaused();
    error VaultInsolvent();
    error InsufficientIdle();

    event LiquidityDeposited(address indexed lp, uint256 amount, uint256 shares);
    event LiquidityWithdrawn(address indexed lp, uint256 shares, uint256 amount);
    event Allocated(uint256 amount);
    event Deallocated(uint256 amount);
    event SessionSignerApproved(address indexed signer, uint256 expiry);
    event SessionSignerRevoked(address indexed signer);
    event DepositsPausedSet(bool paused);

    constructor(
        IERC20 asset_,
        CollateralVault collateralVault_,
        SettlementEngine engine_,
        SignerRegistry signerRegistry_,
        address admin,
        address manager
    ) ERC20("Templars Maker Vault", "tMKR") {
        if (
            address(asset_) == address(0) || address(collateralVault_) == address(0) || address(engine_) == address(0)
                || address(signerRegistry_) == address(0) || admin == address(0) || manager == address(0)
        ) revert InvalidAddress();
        asset = asset_;
        collateralVault = collateralVault_;
        engine = engine_;
        signerRegistry = signerRegistry_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(MANAGER_ROLE, manager);
    }

    /// Shares use the asset's 6-decimal scale.
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// Idle USDC plus the vault account's exchange equity (clamped at zero).
    function totalAssets() public view returns (uint256) {
        uint256 idle = asset.balanceOf(address(this));
        (,, int256 equity,,) = engine.accountState(address(this));
        return equity > 0 ? idle + uint256(equity) : idle;
    }

    function deposit(uint256 amount, address receiver) external nonReentrant returns (uint256 shares) {
        if (depositsPaused) revert DepositsPaused();
        if (receiver == address(0)) revert InvalidAddress();
        if (amount == 0) revert InvalidAmount();
        uint256 supply = totalSupply();
        if (supply == 0) {
            // First deposit sets the 1:1 share price; no NAV read, so it works even
            // while the oracle is stale (an empty vault has no exchange equity anyway).
            if (amount <= DEAD_SHARES) revert InvalidAmount();
            shares = amount - DEAD_SHARES;
            _mint(DEAD_ADDRESS, DEAD_SHARES);
        } else {
            uint256 nav = totalAssets();
            if (nav == 0) revert VaultInsolvent();
            shares = (amount * supply) / nav;
            if (shares == 0) revert InvalidAmount();
        }
        asset.safeTransferFrom(msg.sender, address(this), amount);
        _mint(receiver, shares);
        emit LiquidityDeposited(receiver, amount, shares);
    }

    /// Pays out of idle balance only; if collateral is deployed on the exchange the
    /// manager must `deallocate` first (the bot keeps an idle buffer).
    function withdraw(uint256 shares, address receiver) external nonReentrant returns (uint256 amount) {
        if (receiver == address(0)) revert InvalidAddress();
        if (shares == 0) revert InvalidAmount();
        amount = (shares * totalAssets()) / totalSupply();
        if (amount == 0) revert InvalidAmount();
        _burn(msg.sender, shares);
        if (amount > asset.balanceOf(address(this))) revert InsufficientIdle();
        asset.safeTransfer(receiver, amount);
        emit LiquidityWithdrawn(msg.sender, shares, amount);
    }

    /// Idle USDC -> the vault's own exchange collateral.
    function allocate(uint256 amount) external nonReentrant onlyRole(MANAGER_ROLE) {
        if (amount == 0) revert InvalidAmount();
        asset.forceApprove(address(collateralVault), amount);
        collateralVault.depositFor(address(this), amount);
        emit Allocated(amount);
    }

    /// Exchange collateral -> idle USDC. Reverts if it would breach the vault
    /// account's margin (CollateralVault consults the engine risk hook).
    function deallocate(uint256 amount) external nonReentrant onlyRole(MANAGER_ROLE) {
        if (amount == 0) revert InvalidAmount();
        collateralVault.withdraw(amount, address(this));
        emit Deallocated(amount);
    }

    /// Delegate order-signing to the bot's session key via SignerRegistry (max 30d).
    function approveSessionSigner(address signer, uint256 expiry) external onlyRole(MANAGER_ROLE) {
        signerRegistry.approveSigner(signer, expiry);
        sessionSigner = signer;
        emit SessionSignerApproved(signer, expiry);
    }

    function revokeSessionSigner(address signer) external onlyRole(MANAGER_ROLE) {
        signerRegistry.revokeSigner(signer);
        if (sessionSigner == signer) sessionSigner = address(0);
        emit SessionSignerRevoked(signer);
    }

    function setDepositsPaused(bool paused) external onlyRole(DEFAULT_ADMIN_ROLE) {
        depositsPaused = paused;
        emit DepositsPausedSet(paused);
    }

    /// Assets backing one whole share (1e6), for UI and monitoring.
    function sharePrice() external view returns (uint256) {
        uint256 supply = totalSupply();
        return supply == 0 ? PerpTypes.USDC_UNIT : (totalAssets() * PerpTypes.USDC_UNIT) / supply;
    }
}
