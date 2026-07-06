// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.30;

import {PositionMath} from "../src/libraries/PositionMath.sol";
import {PerpTypes} from "../src/types/PerpTypes.sol";
import {TestBase} from "./TestBase.sol";

contract PositionMathFuzzTest is TestBase {
    function testFuzzOppositeFillNeverIncreasesAbsolutePosition(
        uint96 oldSizeRaw,
        uint96 closeRaw,
        uint96 entryRaw,
        uint96 priceRaw
    ) public pure {
        uint256 oldAbs = uint256(oldSizeRaw % 100e18) + 1;
        uint256 closeAbs = uint256(closeRaw % oldAbs) + 1;
        uint256 entry = uint256(entryRaw % 1_000_000e18) + 1e18;
        uint256 price = uint256(priceRaw % 1_000_000e18) + 1e18;
        PerpTypes.Position memory current = PerpTypes.Position(int256(oldAbs), entry, 0, 0);
        (PerpTypes.Position memory next,) = PositionMath.applyFill(current, -int256(closeAbs), price);
        assertTrue(uint256(next.size) <= oldAbs);
        if (next.size == 0) assertEq(next.entryPrice, 0);
    }

    function testFuzzRoundTripRealizedPnlDirection(uint96 sizeRaw, uint96 entryRaw, uint96 priceRaw) public pure {
        uint256 size = uint256(sizeRaw % 100e18) + 1;
        uint256 entry = uint256(entryRaw % 100_000e18) + 1e18;
        uint256 price = uint256(priceRaw % 100_000e18) + 1e18;
        PerpTypes.Position memory opened = PerpTypes.Position(int256(size), entry, 0, 0);
        (PerpTypes.Position memory closed, int256 pnl) = PositionMath.applyFill(opened, -int256(size), price);
        assertEq(closed.size, 0);
        if (price > entry) assertTrue(pnl >= 0);
        if (price < entry) assertTrue(pnl <= 0);
    }
}

