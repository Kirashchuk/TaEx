use ethers_core::{
    abi::{Token, encode},
    types::{Address, H256, I256, Signature, U256},
    utils::keccak256,
};
use serde::{Deserialize, Serialize};
use std::{
    str::FromStr,
    time::{SystemTime, UNIX_EPOCH},
};
use thiserror::Error;

pub const ARC_CHAIN_ID: u64 = 5_042_002;
pub const MARKET_ID: &str = "0x4254432d50455250000000000000000000000000000000000000000000000000";
pub const SCALE: i128 = 1_000_000_000_000_000_000_000_000_000_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SignedOrder {
    pub account: String,
    pub market_id: String,
    #[serde(with = "i128_string")]
    pub quantity: i128,
    #[serde(with = "i128_string")]
    pub limit_price: i128,
    pub nonce: u64,
    pub expiry: u64,
    #[serde(with = "i128_string")]
    pub max_fee_rate: i128,
    pub reduce_only: bool,
    pub client_order_id: String,
    pub signature: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedOrder {
    pub order: SignedOrder,
    pub order_hash: String,
    pub received_sequence: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MatchFill {
    pub maker: VerifiedOrder,
    pub taker: VerifiedOrder,
    #[serde(with = "i128_string")]
    pub price: i128,
    #[serde(with = "i128_string")]
    pub quantity: i128,
    pub match_sequence: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RiskSnapshot {
    #[serde(with = "i128_string")]
    pub collateral_usdc: i128,
    #[serde(with = "i128_string")]
    pub position_size: i128,
    #[serde(with = "i128_string")]
    pub mark_price: i128,
    #[serde(with = "i128_string")]
    pub initial_margin_rate: i128,
    pub updated_at: u64,
}

impl RiskSnapshot {
    pub fn accepts(&self, order: &SignedOrder, max_age_secs: u64) -> bool {
        let now = unix_time();
        if self.updated_at > now || now.saturating_sub(self.updated_at) > max_age_secs {
            return false;
        }
        let resulting = self.position_size.saturating_add(order.quantity);
        let risk_increasing = resulting.abs() > self.position_size.abs();
        if !risk_increasing {
            return true;
        }
        let notional_u256 = U256::from(resulting.unsigned_abs())
            .saturating_mul(U256::from(self.mark_price.unsigned_abs()))
            / U256::from(SCALE as u128);
        if notional_u256 > U256::from(i128::MAX as u128) {
            return false;
        }
        if self.initial_margin_rate <= 0 || self.initial_margin_rate > 1_000_000_000_000_000_000 {
            return false;
        }
        let required = notional_u256.saturating_mul(U256::from(self.initial_margin_rate as u128))
            / U256::exp10(18);
        required <= U256::from(self.collateral_usdc.max(0) as u128)
    }
}

#[derive(Debug, Error)]
pub enum DomainError {
    #[error("invalid address or bytes value")]
    InvalidHex,
    #[error("invalid order fields")]
    InvalidOrder,
    #[error("order expired")]
    Expired,
    #[error("signature does not recover the account")]
    InvalidSignature,
}

#[derive(Clone)]
pub struct OrderVerifier {
    verifying_contract: Address,
    domain_separator: H256,
}

impl OrderVerifier {
    pub fn new(verifying_contract: &str) -> Result<Self, DomainError> {
        let address = Address::from_str(verifying_contract).map_err(|_| DomainError::InvalidHex)?;
        let domain_typehash = H256::from(keccak256(
            "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)",
        ));
        let separator = H256::from(keccak256(encode(&[
            Token::FixedBytes(domain_typehash.as_bytes().to_vec()),
            Token::FixedBytes(keccak256("Templars Exchange").to_vec()),
            Token::FixedBytes(keccak256("1").to_vec()),
            Token::Uint(U256::from(ARC_CHAIN_ID)),
            Token::Address(address),
        ])));
        Ok(Self {
            verifying_contract: address,
            domain_separator: separator,
        })
    }

    pub fn verifying_contract(&self) -> Address {
        self.verifying_contract
    }

    pub fn verify(
        &self,
        order: SignedOrder,
        received_sequence: u64,
    ) -> Result<VerifiedOrder, DomainError> {
        self.verify_inner(order, received_sequence, true)
    }

    pub fn verify_for_replay(
        &self,
        order: SignedOrder,
        received_sequence: u64,
    ) -> Result<VerifiedOrder, DomainError> {
        self.verify_inner(order, received_sequence, false)
    }

    fn verify_inner(
        &self,
        order: SignedOrder,
        received_sequence: u64,
        enforce_expiry: bool,
    ) -> Result<VerifiedOrder, DomainError> {
        if order.market_id.to_lowercase() != MARKET_ID
            || order.quantity == 0
            || order.limit_price <= 0
            || order.max_fee_rate < 0
        {
            return Err(DomainError::InvalidOrder);
        }
        if enforce_expiry && order.expiry < unix_time() {
            return Err(DomainError::Expired);
        }
        let digest = self.order_digest(&order)?;
        let signature =
            Signature::from_str(&order.signature).map_err(|_| DomainError::InvalidHex)?;
        let recovered = signature
            .recover(digest)
            .map_err(|_| DomainError::InvalidSignature)?;
        let expected = Address::from_str(&order.account).map_err(|_| DomainError::InvalidHex)?;
        if recovered != expected {
            return Err(DomainError::InvalidSignature);
        }
        Ok(VerifiedOrder {
            order,
            order_hash: format!("{digest:#x}"),
            received_sequence,
        })
    }

    pub fn order_digest(&self, order: &SignedOrder) -> Result<H256, DomainError> {
        let account = Address::from_str(&order.account).map_err(|_| DomainError::InvalidHex)?;
        let market = parse_h256(&order.market_id)?;
        let client_id = parse_h256(&order.client_order_id)?;
        let order_typehash = H256::from(keccak256(
            "Order(address account,bytes32 marketId,int256 quantity,uint256 limitPrice,uint256 nonce,uint256 expiry,uint256 maxFeeRate,bool reduceOnly,bytes32 clientOrderId)",
        ));
        let struct_hash = H256::from(keccak256(encode(&[
            Token::FixedBytes(order_typehash.as_bytes().to_vec()),
            Token::Address(account),
            Token::FixedBytes(market.as_bytes().to_vec()),
            Token::Int(i256_token(order.quantity)),
            Token::Uint(U256::from(order.limit_price as u128)),
            Token::Uint(U256::from(order.nonce)),
            Token::Uint(U256::from(order.expiry)),
            Token::Uint(U256::from(order.max_fee_rate as u128)),
            Token::Bool(order.reduce_only),
            Token::FixedBytes(client_id.as_bytes().to_vec()),
        ])));
        Ok(H256::from(keccak256(
            [
                &[0x19, 0x01][..],
                self.domain_separator.as_bytes(),
                struct_hash.as_bytes(),
            ]
            .concat(),
        )))
    }
}

fn parse_h256(value: &str) -> Result<H256, DomainError> {
    H256::from_str(value).map_err(|_| DomainError::InvalidHex)
}

fn i256_token(value: i128) -> U256 {
    I256::from(value).into_raw()
}

pub fn unix_time() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(crate) mod i128_string {
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(value: &i128, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&value.to_string())
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<i128, D::Error> {
        let value = String::deserialize(deserializer)?;
        value.parse().map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vector_order() -> SignedOrder {
        SignedOrder {
            account: "0xe05fcC23807536bEe418f142D19fa0d21BB0cfF7".to_owned(),
            market_id: MARKET_ID.to_owned(),
            quantity: 1_000_000_000_000_000_000,
            limit_price: 50_000_000_000_000_000_000_000,
            nonce: 18,
            expiry: 1_800_003_600,
            max_fee_rate: 500_000_000_000_000,
            reduce_only: false,
            client_order_id: "0x0000000000000000000000000000000000000000000000000000000000000012"
                .to_owned(),
            signature: "0x".to_owned(),
        }
    }

    #[test]
    fn eip712_digest_matches_solidity_vector() {
        let verifier =
            OrderVerifier::new("0xA4AD4f68d0b91CFD19687c881e50f3A00242828c").expect("verifier");
        let digest = verifier.order_digest(&vector_order()).expect("digest");
        assert_eq!(
            format!("{digest:#x}"),
            "0x21fc0b6a120535e30135dc885bf7f87bebcadc66a9448e2df8c042e05c81501e"
        );
    }

    #[test]
    fn risk_snapshot_rejects_stale_and_overflowing_orders() {
        let mut order = vector_order();
        order.expiry = unix_time() + 60;
        let fresh = RiskSnapshot {
            collateral_usdc: 10_000_000_000,
            position_size: 0,
            mark_price: 50_000_000_000_000_000_000_000,
            initial_margin_rate: 100_000_000_000_000_000,
            updated_at: unix_time(),
        };
        assert!(fresh.accepts(&order, 5));

        let stale = RiskSnapshot {
            updated_at: unix_time().saturating_sub(6),
            ..fresh.clone()
        };
        assert!(!stale.accepts(&order, 5));

        order.quantity = i128::MAX;
        order.limit_price = i128::MAX;
        assert!(!fresh.accepts(&order, 5));
    }

    #[test]
    fn wire_format_keeps_fixed_point_values_as_decimal_strings() {
        let encoded = serde_json::to_value(vector_order()).expect("serialize");
        assert_eq!(encoded["quantity"], "1000000000000000000");
        assert_eq!(encoded["limitPrice"], "50000000000000000000000");
    }
}
