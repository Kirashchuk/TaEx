use crate::domain::{MatchFill, VerifiedOrder};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};
use thiserror::Error;

#[derive(Debug, Clone)]
struct RestingOrder {
    verified: VerifiedOrder,
    remaining: i128,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Level {
    pub price: i128,
    pub quantity: i128,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct BookSnapshot {
    pub bids: Vec<Level>,
    pub asks: Vec<Level>,
    pub sequence: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenOrder {
    pub client_order_id: String,
    pub side: String,
    #[serde(with = "crate::domain::i128_string")]
    pub quantity: i128,
    #[serde(with = "crate::domain::i128_string")]
    pub remaining: i128,
    #[serde(with = "crate::domain::i128_string")]
    pub limit_price: i128,
    pub expiry: u64,
    pub reduce_only: bool,
    pub received_sequence: u64,
}

#[derive(Debug, Error)]
pub enum BookError {
    #[error("duplicate client order id")]
    DuplicateOrder,
    #[error("order not found")]
    OrderNotFound,
    #[error("post-only order would cross the book")]
    PostOnlyWouldCross,
}

#[derive(Default)]
pub struct OrderBook {
    bids: BTreeMap<i128, VecDeque<RestingOrder>>,
    asks: BTreeMap<i128, VecDeque<RestingOrder>>,
    next_match_sequence: u64,
    last_command_sequence: u64,
}

impl OrderBook {
    pub fn place(&mut self, incoming: VerifiedOrder) -> Result<Vec<MatchFill>, BookError> {
        if self.has_order(&incoming.order.account, &incoming.order.client_order_id) {
            return Err(BookError::DuplicateOrder);
        }
        let is_buy = incoming.order.quantity > 0;
        if incoming.order.post_only {
            let best_opposite = if is_buy {
                self.asks.keys().next().copied()
            } else {
                self.bids.keys().next_back().copied()
            };
            let would_cross = best_opposite.is_some_and(|price| {
                if is_buy {
                    incoming.order.limit_price >= price
                } else {
                    incoming.order.limit_price <= price
                }
            });
            if would_cross {
                return Err(BookError::PostOnlyWouldCross);
            }
        }
        self.last_command_sequence = incoming.received_sequence;
        let mut remaining = incoming.order.quantity.abs();
        let mut fills = Vec::new();

        while remaining > 0 {
            let best_price = if is_buy {
                self.asks.keys().next().copied()
            } else {
                self.bids.keys().next_back().copied()
            };
            let Some(best_price) = best_price else { break };
            let crosses = if is_buy {
                incoming.order.limit_price >= best_price
            } else {
                incoming.order.limit_price <= best_price
            };
            if !crosses {
                break;
            }

            let side = if is_buy {
                &mut self.asks
            } else {
                &mut self.bids
            };
            let mut resting = side
                .get_mut(&best_price)
                .expect("level exists")
                .pop_front()
                .expect("order exists");

            if resting
                .verified
                .order
                .account
                .eq_ignore_ascii_case(&incoming.order.account)
            {
                // Deterministic decrement-and-cancel STP: both sides are reduced by the smaller quantity.
                let decrement = remaining.min(resting.remaining);
                remaining -= decrement;
                resting.remaining -= decrement;
                if resting.remaining > 0 {
                    side.get_mut(&best_price)
                        .expect("level exists")
                        .push_front(resting);
                }
            } else {
                let quantity = remaining.min(resting.remaining);
                remaining -= quantity;
                resting.remaining -= quantity;
                self.next_match_sequence += 1;
                fills.push(MatchFill {
                    maker: resting.verified.clone(),
                    taker: incoming.clone(),
                    price: best_price,
                    quantity,
                    match_sequence: self.next_match_sequence,
                });
                if resting.remaining > 0 {
                    side.get_mut(&best_price)
                        .expect("level exists")
                        .push_front(resting);
                }
            }

            if side.get(&best_price).is_some_and(VecDeque::is_empty) {
                side.remove(&best_price);
            }
        }

        // IOC (market orders): the unfilled remainder is dropped instead of resting
        if remaining > 0 && incoming.order.time_in_force == crate::domain::TimeInForce::Gtc {
            let resting = RestingOrder {
                verified: incoming.clone(),
                remaining,
            };
            let side = if is_buy {
                &mut self.bids
            } else {
                &mut self.asks
            };
            side.entry(incoming.order.limit_price)
                .or_default()
                .push_back(resting);
        }
        Ok(fills)
    }

    pub fn cancel(
        &mut self,
        account: &str,
        client_order_id: &str,
        sequence: u64,
    ) -> Result<(), BookError> {
        self.last_command_sequence = sequence;
        if remove_order(&mut self.bids, account, client_order_id)
            || remove_order(&mut self.asks, account, client_order_id)
        {
            Ok(())
        } else {
            Err(BookError::OrderNotFound)
        }
    }

    pub fn snapshot(&self, depth: usize) -> BookSnapshot {
        let bids = self
            .bids
            .iter()
            .rev()
            .take(depth)
            .map(|(price, orders)| Level {
                price: *price,
                quantity: orders.iter().map(|o| o.remaining).sum(),
            })
            .collect();
        let asks = self
            .asks
            .iter()
            .take(depth)
            .map(|(price, orders)| Level {
                price: *price,
                quantity: orders.iter().map(|o| o.remaining).sum(),
            })
            .collect();
        BookSnapshot {
            bids,
            asks,
            sequence: self.last_command_sequence,
        }
    }

    pub fn open_orders(&self, account: &str) -> Vec<OpenOrder> {
        let collect = |side: &BTreeMap<i128, VecDeque<RestingOrder>>, label: &str| {
            side.values()
                .flatten()
                .filter(|resting| resting.verified.order.account.eq_ignore_ascii_case(account))
                .map(|resting| OpenOrder {
                    client_order_id: resting.verified.order.client_order_id.clone(),
                    side: label.to_owned(),
                    quantity: resting.verified.order.quantity,
                    remaining: resting.remaining,
                    limit_price: resting.verified.order.limit_price,
                    expiry: resting.verified.order.expiry,
                    reduce_only: resting.verified.order.reduce_only,
                    received_sequence: resting.verified.received_sequence,
                })
                .collect::<Vec<_>>()
        };
        let mut orders = collect(&self.bids, "buy");
        orders.extend(collect(&self.asks, "sell"));
        orders.sort_by_key(|order| order.received_sequence);
        orders
    }

    pub fn has_order(&self, account: &str, client_order_id: &str) -> bool {
        self.bids
            .values()
            .chain(self.asks.values())
            .flatten()
            .any(|order| {
                order.verified.order.account.eq_ignore_ascii_case(account)
                    && order
                        .verified
                        .order
                        .client_order_id
                        .eq_ignore_ascii_case(client_order_id)
            })
    }
}

fn remove_order(
    side: &mut BTreeMap<i128, VecDeque<RestingOrder>>,
    account: &str,
    client_order_id: &str,
) -> bool {
    let mut removed = false;
    side.retain(|_, orders| {
        let before = orders.len();
        orders.retain(|order| {
            !(order.verified.order.account.eq_ignore_ascii_case(account)
                && order
                    .verified
                    .order
                    .client_order_id
                    .eq_ignore_ascii_case(client_order_id))
        });
        removed |= before != orders.len();
        !orders.is_empty()
    });
    removed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{MARKET_ID, SignedOrder};

    fn order(
        account: &str,
        client_id: u64,
        quantity: i128,
        price: i128,
        sequence: u64,
    ) -> VerifiedOrder {
        VerifiedOrder {
            order: SignedOrder {
                account: account.to_owned(),
                market_id: MARKET_ID.to_owned(),
                quantity,
                limit_price: price,
                nonce: client_id,
                expiry: u64::MAX,
                max_fee_rate: 500_000_000_000_000,
                reduce_only: false,
                client_order_id: format!("0x{client_id:064x}"),
                signature: "0x00".to_owned(),
                time_in_force: crate::domain::TimeInForce::Gtc,
                post_only: false,
            },
            order_hash: format!("0x{:064x}", client_id + 1000),
            received_sequence: sequence,
        }
    }

    #[test]
    fn matches_price_time_priority_and_partial_fills() {
        let mut book = OrderBook::default();
        book.place(order("0x01", 1, -2_000, 100, 1)).unwrap();
        book.place(order("0x02", 2, -2_000, 100, 2)).unwrap();
        let fills = book.place(order("0x03", 3, 3_000, 101, 3)).unwrap();
        assert_eq!(fills.len(), 2);
        assert_eq!(
            fills[0].maker.order.client_order_id,
            format!("0x{:064x}", 1)
        );
        assert_eq!(fills[0].quantity, 2_000);
        assert_eq!(fills[1].quantity, 1_000);
        assert_eq!(book.snapshot(10).asks[0].quantity, 1_000);
    }

    #[test]
    fn self_trade_prevention_never_emits_fill() {
        let mut book = OrderBook::default();
        book.place(order("0x01", 1, -1_000, 100, 1)).unwrap();
        let fills = book.place(order("0x01", 2, 1_000, 100, 2)).unwrap();
        assert!(fills.is_empty());
        assert!(book.snapshot(10).asks.is_empty());
    }

    fn order_with(
        base: VerifiedOrder,
        time_in_force: crate::domain::TimeInForce,
        post_only: bool,
    ) -> VerifiedOrder {
        VerifiedOrder {
            order: SignedOrder {
                time_in_force,
                post_only,
                ..base.order
            },
            ..base
        }
    }

    #[test]
    fn ioc_orders_take_liquidity_and_never_rest() {
        let mut book = OrderBook::default();
        book.place(order("0x01", 1, -1_000, 100, 1)).unwrap();
        let ioc = order_with(
            order("0x02", 2, 3_000, 100, 2),
            crate::domain::TimeInForce::Ioc,
            false,
        );
        let fills = book.place(ioc).unwrap();
        assert_eq!(fills.len(), 1);
        assert_eq!(fills[0].quantity, 1_000);
        // the 2_000 remainder is dropped, not rested
        assert!(book.snapshot(10).bids.is_empty());
        assert!(book.snapshot(10).asks.is_empty());
    }

    #[test]
    fn post_only_rejects_crossing_and_rests_passive() {
        let mut book = OrderBook::default();
        book.place(order("0x01", 1, -1_000, 100, 1)).unwrap();
        let crossing = order_with(
            order("0x02", 2, 1_000, 100, 2),
            crate::domain::TimeInForce::Gtc,
            true,
        );
        assert!(matches!(
            book.place(crossing),
            Err(BookError::PostOnlyWouldCross)
        ));
        // book unchanged after the rejection
        assert_eq!(book.snapshot(10).asks[0].quantity, 1_000);

        let passive = order_with(
            order("0x02", 3, 1_000, 99, 3),
            crate::domain::TimeInForce::Gtc,
            true,
        );
        let fills = book.place(passive).unwrap();
        assert!(fills.is_empty());
        assert_eq!(book.snapshot(10).bids[0].price, 99);
    }

    #[test]
    fn open_orders_returns_resting_orders_for_account_only() {
        let mut book = OrderBook::default();
        book.place(order("0x01", 1, 2_000, 99, 1)).unwrap();
        book.place(order("0x01", 2, -3_000, 105, 2)).unwrap();
        book.place(order("0x02", 3, 1_000, 98, 3)).unwrap();
        // partial fill: taker consumes half of the resting ask
        book.place(order("0x02", 4, 1_500, 105, 4)).unwrap();

        let orders = book.open_orders("0x01");
        assert_eq!(orders.len(), 2);
        assert_eq!(orders[0].side, "buy");
        assert_eq!(orders[0].remaining, 2_000);
        assert_eq!(orders[1].side, "sell");
        assert_eq!(orders[1].quantity, -3_000);
        assert_eq!(orders[1].remaining, 1_500);
        assert_eq!(book.open_orders("0x03").len(), 0);
        // case-insensitive account match
        assert_eq!(book.open_orders("0X01").len(), 2);
    }

    #[test]
    fn client_order_ids_are_scoped_to_account() {
        let mut book = OrderBook::default();
        book.place(order(
            "0x0000000000000000000000000000000000000001",
            1,
            1,
            100,
            1,
        ))
        .expect("first order");
        let result = book.place(order(
            "0x0000000000000000000000000000000000000002",
            1,
            1,
            99,
            2,
        ));
        assert!(result.is_ok());
    }
}
