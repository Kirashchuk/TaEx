// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

interface IOracleAdapter {
    function getPrice(bytes32 marketId)
        external
        view
        returns (uint256 price, uint256 publishTime, uint256 confidence, uint256 sequence);
}

