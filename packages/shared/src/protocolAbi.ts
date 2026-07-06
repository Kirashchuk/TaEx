import { parseAbi } from "viem";

export const protocolAbi = parseAbi([
  "event FillSettled(bytes32 indexed fillId, bytes32 indexed marketId, address indexed maker, address taker, uint256 price, uint256 quantity, uint256 makerFee, uint256 takerFee, uint256 matchSequence)",
  "event FundingIndexUpdated(bytes32 indexed marketId, int256 previousIndex, int256 newIndex, uint256 epoch)",
  "event FundingApplied(address indexed account, bytes32 indexed marketId, int256 payment, int256 index)",
  "event LiquidationExecuted(address indexed account, bytes32 indexed marketId, uint256 quantity, uint256 price, uint256 deficit)",
  "event NonceCancelled(address indexed account, uint256 nonce)",
  "event MinimumNonceUpdated(address indexed account, uint256 minNonce)",
  "event ProtocolPaused(bool paused)",
]);

export const vaultAbi = parseAbi([
  "event Deposited(address indexed account, address indexed payer, uint256 amount)",
  "event Withdrawn(address indexed account, address indexed recipient, uint256 amount)",
  "event CollateralMoved(address indexed from, address indexed to, bytes32 indexed reason, uint256 amount)",
  "function collateralOf(address account) view returns (uint256)",
  "function deposit(uint256 amount)",
  "function withdraw(uint256 amount, address recipient)",
  "function totalClaims() view returns (uint256)",
  "function isSolvent() view returns (bool)",
]);

export const ledgerAbi = parseAbi([
  "event PositionUpdated(address indexed account, bytes32 indexed marketId, int256 size, uint256 entryPrice, int256 realizedPnl, int256 fundingPayment)",
  "event SystemExposureUpdated(bytes32 indexed marketId, int256 exposure)",
  "function getPosition(address account, bytes32 marketId) view returns ((int256 size,uint256 entryPrice,int256 realizedPnl,int256 lastFundingIndex))",
]);

export const oracleAbi = parseAbi([
  "function getPrice(bytes32 marketId) view returns (uint256 price, uint256 publishTime, uint256 confidence, uint256 sequence)",
]);

export const riskConfigAbi = parseAbi([
  "function getConfig(bytes32 marketId) view returns ((uint256 initialMarginRate,uint256 maintenanceMarginRate,uint256 liquidationFeeRate,uint256 maxOpenInterest,uint256 maxPositionSize,uint256 maxPriceDeviation,uint256 maxOracleAge,uint256 maxFundingRate,uint256 minOrderNotional))",
]);

export const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);
