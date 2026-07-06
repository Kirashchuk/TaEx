// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {PerpTypes} from "../types/PerpTypes.sol";

library FixedPointMath {
    using SafeCast for uint256;

    error IntMinUnsupported();

    function abs(int256 value) internal pure returns (uint256) {
        if (value == type(int256).min) revert IntMinUnsupported();
        return uint256(value < 0 ? -value : value);
    }

    function mulDivUp(uint256 x, uint256 y, uint256 denominator) internal pure returns (uint256 result) {
        result = Math.mulDiv(x, y, denominator);
        if (mulmod(x, y, denominator) != 0) result += 1;
    }

    function notional(uint256 size, uint256 price) internal pure returns (uint256) {
        return Math.mulDiv(size, price, PerpTypes.NOTIONAL_SCALE);
    }

    function notionalUp(uint256 size, uint256 price) internal pure returns (uint256) {
        return mulDivUp(size, price, PerpTypes.NOTIONAL_SCALE);
    }

    function marginUp(uint256 size, uint256 price, uint256 rate) internal pure returns (uint256) {
        return mulDivUp(notionalUp(size, price), rate, PerpTypes.WAD);
    }

    function signedPricePnl(int256 size, uint256 entryPrice, uint256 markPrice) internal pure returns (int256) {
        if (size == 0 || entryPrice == markPrice) return 0;
        uint256 magnitude = Math.mulDiv(abs(size), absDiff(markPrice, entryPrice), PerpTypes.NOTIONAL_SCALE);
        bool positive = (size > 0 && markPrice > entryPrice) || (size < 0 && markPrice < entryPrice);
        int256 signedMagnitude = magnitude.toInt256();
        return positive ? signedMagnitude : -signedMagnitude;
    }

    function signedBaseIndexPnl(int256 size, int256 indexDelta) internal pure returns (int256) {
        if (size == 0 || indexDelta == 0) return 0;
        uint256 magnitude = Math.mulDiv(abs(size), abs(indexDelta), PerpTypes.NOTIONAL_SCALE);
        int256 signedMagnitude = magnitude.toInt256();
        return (size > 0) == (indexDelta > 0) ? signedMagnitude : -signedMagnitude;
    }

    function absDiff(uint256 a, uint256 b) internal pure returns (uint256) {
        return a >= b ? a - b : b - a;
    }

    function sameSign(int256 a, int256 b) internal pure returns (bool) {
        return (a > 0 && b > 0) || (a < 0 && b < 0);
    }
}
