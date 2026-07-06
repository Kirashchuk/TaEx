// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.30;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {PerpTypes} from "../types/PerpTypes.sol";
import {FixedPointMath} from "./FixedPointMath.sol";

library PositionMath {
    using SafeCast for uint256;

    error ZeroDelta();

    function applyFill(PerpTypes.Position memory current, int256 delta, uint256 price)
        internal
        pure
        returns (PerpTypes.Position memory next, int256 realizedDelta)
    {
        if (delta == 0) revert ZeroDelta();
        next = current;
        int256 oldSize = current.size;
        int256 newSize = oldSize + delta;

        if (oldSize == 0) {
            next.size = delta;
            next.entryPrice = price;
            return (next, 0);
        }

        if (FixedPointMath.sameSign(oldSize, delta)) {
            uint256 oldAbs = FixedPointMath.abs(oldSize);
            uint256 deltaAbs = FixedPointMath.abs(delta);
            uint256 total = oldAbs + deltaAbs;
            next.size = newSize;
            next.entryPrice = Math.mulDiv(oldAbs, current.entryPrice, total) + Math.mulDiv(deltaAbs, price, total);
            return (next, 0);
        }

        uint256 closing = Math.min(FixedPointMath.abs(oldSize), FixedPointMath.abs(delta));
        uint256 magnitude =
            Math.mulDiv(closing, FixedPointMath.absDiff(price, current.entryPrice), PerpTypes.NOTIONAL_SCALE);
        bool profit = (oldSize > 0 && price > current.entryPrice) || (oldSize < 0 && price < current.entryPrice);
        int256 signedMagnitude = magnitude.toInt256();
        realizedDelta = profit ? signedMagnitude : -signedMagnitude;

        next.size = newSize;
        next.realizedPnl = current.realizedPnl + realizedDelta;
        if (newSize == 0) next.entryPrice = 0;
        else if (!FixedPointMath.sameSign(oldSize, newSize)) next.entryPrice = price;
    }
}
