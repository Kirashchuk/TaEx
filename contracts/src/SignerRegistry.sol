// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

/// @notice Per-account delegation of order-signing rights to ephemeral session keys
/// (1-click trading). A session key may sign orders on the account's behalf but has
/// no other rights: withdrawals go straight from the owner wallet to the vault and
/// never consult this registry.
contract SignerRegistry {
    uint256 public constant MAX_DELEGATION_SECONDS = 30 days;

    /// account => session signer => expiry unix timestamp (0 = not approved)
    mapping(address => mapping(address => uint256)) public signerExpiry;

    event SignerApproved(address indexed account, address indexed signer, uint256 expiry);
    event SignerRevoked(address indexed account, address indexed signer);

    error InvalidSigner();
    error InvalidExpiry();

    function approveSigner(address signer, uint256 expiry) external {
        if (signer == address(0) || signer == msg.sender) revert InvalidSigner();
        if (expiry <= block.timestamp || expiry > block.timestamp + MAX_DELEGATION_SECONDS) {
            revert InvalidExpiry();
        }
        signerExpiry[msg.sender][signer] = expiry;
        emit SignerApproved(msg.sender, signer, expiry);
    }

    function revokeSigner(address signer) external {
        signerExpiry[msg.sender][signer] = 0;
        emit SignerRevoked(msg.sender, signer);
    }

    function isApproved(address account, address signer) external view returns (bool) {
        return signerExpiry[account][signer] >= block.timestamp;
    }
}
