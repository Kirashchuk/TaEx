use crate::{
    book::{BookError, BookSnapshot, OrderBook},
    domain::{
        MatchFill, OrderVerifier, RiskSnapshot, SignedCancel, SignedOrder, TriggerOrder,
        VerifiedOrder, unix_time,
    },
    journal::{Journal, JournalRecord},
};
use anyhow::{Context, Result};
use axum::{
    Json, Router,
    extract::{
        Path, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    env,
    path::PathBuf,
    sync::Arc,
    time::Instant,
};
use thiserror::Error;
use tokio::sync::{Mutex, broadcast};
use tower_http::{
    cors::{Any, CorsLayer},
    trace::TraceLayer,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum EngineEvent {
    Book(BookSnapshot),
    Fill(Box<MatchFill>),
    Cancelled {
        account: String,
        client_order_id: String,
    },
}

#[derive(Debug, Error)]
pub enum ApiError {
    #[error("validation failed: {0}")]
    Validation(String),
    #[error("risk snapshot missing, stale, or insufficient")]
    RiskRejected,
    #[error("duplicate nonce")]
    DuplicateNonce,
    #[error("unauthorized")]
    Unauthorized,
    #[error("rate limit exceeded")]
    RateLimited,
    #[error("order book: {0}")]
    Book(#[from] BookError),
    #[error("journal: {0}")]
    Journal(String),
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = match self {
            Self::Validation(_) | Self::RiskRejected | Self::DuplicateNonce => {
                StatusCode::UNPROCESSABLE_ENTITY
            }
            Self::Unauthorized => StatusCode::UNAUTHORIZED,
            Self::RateLimited => StatusCode::TOO_MANY_REQUESTS,
            Self::Book(BookError::OrderNotFound) => StatusCode::NOT_FOUND,
            Self::Book(BookError::DuplicateOrder) => StatusCode::CONFLICT,
            Self::Book(BookError::PostOnlyWouldCross) => StatusCode::UNPROCESSABLE_ENTITY,
            Self::Journal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        (status, Json(json!({"error": self.to_string()}))).into_response()
    }
}

/// Token-bucket limiter keyed by account (plus one global bucket under the empty key).
/// The matcher sits behind the web proxy, so every request shares a source IP —
/// accounts are the only meaningful rate-limit key.
pub struct RateLimiter {
    per_second: f64,
    burst: f64,
    global_per_second: f64,
    global_burst: f64,
    buckets: HashMap<String, (f64, Instant)>,
}

impl RateLimiter {
    pub fn from_env() -> Self {
        Self {
            per_second: env_f64("RATE_LIMIT_ORDERS_PER_SEC", 5.0),
            burst: env_f64("RATE_LIMIT_ORDERS_BURST", 10.0),
            global_per_second: env_f64("RATE_LIMIT_GLOBAL_PER_SEC", 50.0),
            global_burst: env_f64("RATE_LIMIT_GLOBAL_BURST", 100.0),
            buckets: HashMap::new(),
        }
    }

    pub fn check(&mut self, account: &str) -> Result<(), ApiError> {
        if self.buckets.len() > 10_000 {
            let now = Instant::now();
            self.buckets
                .retain(|_, (_, last)| now.duration_since(*last).as_secs() < 600);
        }
        let (global_rate, global_burst) = (self.global_per_second, self.global_burst);
        if !Self::take(&mut self.buckets, "", global_rate, global_burst) {
            return Err(ApiError::RateLimited);
        }
        let (rate, burst) = (self.per_second, self.burst);
        if !Self::take(&mut self.buckets, &account.to_lowercase(), rate, burst) {
            return Err(ApiError::RateLimited);
        }
        Ok(())
    }

    fn take(
        buckets: &mut HashMap<String, (f64, Instant)>,
        key: &str,
        rate: f64,
        burst: f64,
    ) -> bool {
        let now = Instant::now();
        let (tokens, last) = buckets.entry(key.to_owned()).or_insert((burst, now));
        *tokens = (*tokens + now.duration_since(*last).as_secs_f64() * rate).min(burst);
        *last = now;
        if *tokens >= 1.0 {
            *tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

fn env_f64(name: &str, fallback: f64) -> f64 {
    env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(fallback)
}

pub struct Matcher {
    verifier: OrderVerifier,
    journal: Journal,
    book: OrderBook,
    risk: HashMap<String, RiskSnapshot>,
    /// account (lowercase) -> approved session-key signers (lowercase 0x addresses),
    /// mirrored from the SignerRegistry via the risk-snapshot channel.
    delegations: HashMap<String, HashSet<String>>,
    seen_nonces: HashSet<(String, u64)>,
    seen_client_ids: HashSet<(String, String)>,
    fills: Vec<MatchFill>,
    triggers: HashMap<(String, String), TriggerOrder>,
    last_mark: Option<i128>,
    /// Max age (seconds) of a risk snapshot the matcher will trade against. Kept below the
    /// on-chain maxOracleAge (30s) so an accepted order still settles before the oracle
    /// goes stale on-chain. Configurable via RISK_MAX_AGE_SECONDS; the tight default made
    /// the accept window ~5s out of each oracle interval, rejecting most manual orders.
    risk_max_age_secs: u64,
    events: broadcast::Sender<EngineEvent>,
}

impl Matcher {
    pub fn open(verifying_contract: &str, journal_path: PathBuf) -> Result<Self> {
        let verifier =
            OrderVerifier::new(verifying_contract).context("invalid verifying contract")?;
        let (journal, records) = Journal::open(journal_path)?;
        let (events, _) = broadcast::channel(1024);
        let risk_max_age_secs = env::var("RISK_MAX_AGE_SECONDS")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(20);
        let mut matcher = Self {
            verifier,
            journal,
            book: OrderBook::default(),
            risk: HashMap::new(),
            delegations: HashMap::new(),
            seen_nonces: HashSet::new(),
            seen_client_ids: HashSet::new(),
            fills: Vec::new(),
            triggers: HashMap::new(),
            last_mark: None,
            risk_max_age_secs,
            events,
        };
        matcher.replay(records)?;
        Ok(matcher)
    }

    pub fn place(&mut self, order: SignedOrder) -> Result<Vec<MatchFill>, ApiError> {
        let key = (order.account.to_lowercase(), order.nonce);
        let client_key = (
            order.account.to_lowercase(),
            order.client_order_id.to_lowercase(),
        );
        let empty = HashSet::new();
        let delegates = self
            .delegations
            .get(&order.account.to_lowercase())
            .unwrap_or(&empty);
        let verified_pre = self
            .verifier
            .verify_delegated(order.clone(), 0, delegates)
            .map_err(|e| {
                let _ = self.journal.append(
                    "place",
                    serde_json::to_value(&order).unwrap_or(Value::Null),
                    "rejected-signature",
                );
                ApiError::Validation(e.to_string())
            })?;
        if self.seen_nonces.contains(&key) {
            self.journal
                .append(
                    "place",
                    serde_json::to_value(&order).unwrap(),
                    "rejected-nonce",
                )
                .map_err(|e| ApiError::Journal(e.to_string()))?;
            return Err(ApiError::DuplicateNonce);
        }
        if self.seen_client_ids.contains(&client_key)
            || self.book.has_order(&order.account, &order.client_order_id)
        {
            self.journal
                .append(
                    "place",
                    serde_json::to_value(&order).unwrap(),
                    "rejected-client-order-id",
                )
                .map_err(|e| ApiError::Journal(e.to_string()))?;
            return Err(ApiError::Book(BookError::DuplicateOrder));
        }
        let snapshot = self
            .risk
            .get(&order.account.to_lowercase())
            .cloned()
            .unwrap_or_default();
        if !snapshot.accepts(&order, self.risk_max_age_secs) {
            self.journal
                .append(
                    "place",
                    serde_json::to_value(&order).unwrap(),
                    "rejected-risk",
                )
                .map_err(|e| ApiError::Journal(e.to_string()))?;
            return Err(ApiError::RiskRejected);
        }
        let record = self
            .journal
            .append("place", serde_json::to_value(&order).unwrap(), "accepted")
            .map_err(|e| ApiError::Journal(e.to_string()))?;
        let verified = VerifiedOrder {
            received_sequence: record.sequence,
            ..verified_pre
        };
        let fills = self.book.place(verified)?;
        self.seen_nonces.insert(key);
        self.seen_client_ids.insert(client_key);
        self.fills.extend(fills.clone());
        for fill in &fills {
            let _ = self.events.send(EngineEvent::Fill(Box::new(fill.clone())));
        }
        let _ = self.events.send(EngineEvent::Book(self.book.snapshot(20)));
        Ok(fills)
    }

    pub fn place_trigger(&mut self, trigger: TriggerOrder) -> Result<(), ApiError> {
        let key = trigger_key(&trigger.order.account, &trigger.order.client_order_id);
        // verify the embedded order now so a bad signature never sits armed
        let empty = HashSet::new();
        let delegates = self
            .delegations
            .get(&trigger.order.account.to_lowercase())
            .unwrap_or(&empty);
        self.verifier
            .verify_delegated(trigger.order.clone(), 0, delegates)
            .map_err(|e| {
                let _ = self.journal.append(
                    "trigger-place",
                    serde_json::to_value(&trigger).unwrap_or(Value::Null),
                    "rejected-signature",
                );
                ApiError::Validation(e.to_string())
            })?;
        if trigger.trigger_price <= 0 {
            return Err(ApiError::Validation(
                "trigger price must be positive".to_owned(),
            ));
        }
        if self.triggers.contains_key(&key)
            || self.seen_client_ids.contains(&key)
            || self
                .book
                .has_order(&trigger.order.account, &trigger.order.client_order_id)
        {
            return Err(ApiError::Book(BookError::DuplicateOrder));
        }
        self.journal
            .append(
                "trigger-place",
                serde_json::to_value(&trigger).unwrap(),
                "accepted",
            )
            .map_err(|e| ApiError::Journal(e.to_string()))?;
        self.triggers.insert(key, trigger);
        Ok(())
    }

    pub fn cancel_trigger(&mut self, cancel: SignedCancel) -> Result<(), ApiError> {
        let empty = HashSet::new();
        let delegates = self
            .delegations
            .get(&cancel.account.to_lowercase())
            .unwrap_or(&empty);
        if let Err(error) = self
            .verifier
            .verify_cancel_delegated(&cancel, 120, delegates)
        {
            return Err(match error {
                crate::domain::DomainError::Expired => {
                    ApiError::Validation("cancel timestamp outside the allowed window".to_owned())
                }
                _ => ApiError::Unauthorized,
            });
        }
        let key = trigger_key(&cancel.account, &cancel.client_order_id);
        if self.triggers.remove(&key).is_none() {
            return Err(ApiError::Book(BookError::OrderNotFound));
        }
        self.journal
            .append(
                "trigger-cancel",
                json!({"account": cancel.account, "clientOrderId": cancel.client_order_id}),
                "accepted",
            )
            .map_err(|e| ApiError::Journal(e.to_string()))?;
        Ok(())
    }

    pub fn triggers_for(&self, account: &str) -> Vec<TriggerOrder> {
        let account = account.to_lowercase();
        self.triggers
            .iter()
            .filter(|((owner, _), _)| owner == &account)
            .map(|(_, trigger)| trigger.clone())
            .collect()
    }

    /// Called on every risk-snapshot push. Promotes due triggers into the book;
    /// a trigger survives risk-window rejections (retried on the next mark) but is
    /// dropped on any terminal error (expiry, duplicate nonce, bad signature).
    pub fn note_mark(&mut self, mark: i128) {
        self.last_mark = Some(mark);
        let due: Vec<(String, String)> = self
            .triggers
            .iter()
            .filter(|(_, trigger)| trigger.is_due(mark))
            .map(|(key, _)| key.clone())
            .collect();
        for key in due {
            let Some(trigger) = self.triggers.get(&key).cloned() else {
                continue;
            };
            if trigger.order.expiry < unix_time() {
                self.triggers.remove(&key);
                let _ = self.journal.append(
                    "trigger-cancel",
                    json!({"account": key.0, "clientOrderId": key.1, "reason": "expired"}),
                    "accepted",
                );
                continue;
            }
            match self.place(trigger.order.clone()) {
                Ok(_) | Err(ApiError::Book(BookError::PostOnlyWouldCross)) => {
                    self.triggers.remove(&key);
                    let _ = self.journal.append(
                        "trigger-promote",
                        json!({"account": key.0, "clientOrderId": key.1, "mark": mark.to_string()}),
                        "accepted",
                    );
                }
                Err(ApiError::RiskRejected) => {
                    // risk snapshot outside its freshness window — keep armed, retry next mark
                }
                Err(_) => {
                    self.triggers.remove(&key);
                }
            }
        }
    }

    pub fn cancel_signed(&mut self, cancel: SignedCancel) -> Result<(), ApiError> {
        let verify = {
            let empty = HashSet::new();
            let delegates = self
                .delegations
                .get(&cancel.account.to_lowercase())
                .unwrap_or(&empty);
            self.verifier
                .verify_cancel_delegated(&cancel, 120, delegates)
        };
        if let Err(error) = verify {
            let _ = self.journal.append(
                "cancel",
                serde_json::to_value(&cancel).unwrap_or(Value::Null),
                "rejected-signature",
            );
            return Err(match error {
                crate::domain::DomainError::Expired => {
                    ApiError::Validation("cancel timestamp outside the allowed window".to_owned())
                }
                _ => ApiError::Unauthorized,
            });
        }
        self.cancel(&cancel.account, &cancel.client_order_id)
    }

    pub fn cancel(&mut self, account: &str, client_order_id: &str) -> Result<(), ApiError> {
        let payload = json!({"account":account,"clientOrderId":client_order_id});
        if !self.book.has_order(account, client_order_id) {
            self.journal
                .append("cancel", payload, "rejected-not-found")
                .map_err(|e| ApiError::Journal(e.to_string()))?;
            return Err(ApiError::Book(BookError::OrderNotFound));
        }
        let payload = json!({"account":account,"clientOrderId":client_order_id});
        let record = self
            .journal
            .append("cancel", payload, "accepted")
            .map_err(|e| ApiError::Journal(e.to_string()))?;
        self.book
            .cancel(account, client_order_id, record.sequence)?;
        let _ = self.events.send(EngineEvent::Cancelled {
            account: account.to_owned(),
            client_order_id: client_order_id.to_owned(),
        });
        let _ = self.events.send(EngineEvent::Book(self.book.snapshot(20)));
        Ok(())
    }

    fn replay(&mut self, records: Vec<JournalRecord>) -> Result<()> {
        for record in records.into_iter().filter(|r| r.outcome == "accepted") {
            match record.command_type.as_str() {
                "place" => {
                    let order: SignedOrder = serde_json::from_value(record.payload)?;
                    let key = (order.account.to_lowercase(), order.nonce);
                    let client_key = (
                        order.account.to_lowercase(),
                        order.client_order_id.to_lowercase(),
                    );
                    // Historical acceptance is already committed in the hash-chained journal.
                    // Revalidate signature/shape, but do not reject recovery because wall time advanced.
                    let verified = self.verifier.verify_for_replay(order, record.sequence)?;
                    let fills = self.book.place(verified)?;
                    self.fills.extend(fills);
                    self.seen_nonces.insert(key);
                    self.seen_client_ids.insert(client_key);
                }
                "cancel" => {
                    let account = record
                        .payload
                        .get("account")
                        .and_then(Value::as_str)
                        .context("cancel account")?;
                    let client_id = record
                        .payload
                        .get("clientOrderId")
                        .and_then(Value::as_str)
                        .context("cancel id")?;
                    self.book.cancel(account, client_id, record.sequence)?;
                }
                "trigger-place" => {
                    let trigger: TriggerOrder = serde_json::from_value(record.payload)?;
                    let key = trigger_key(&trigger.order.account, &trigger.order.client_order_id);
                    self.triggers.insert(key, trigger);
                }
                "trigger-cancel" | "trigger-promote" => {
                    let account = record
                        .payload
                        .get("account")
                        .and_then(Value::as_str)
                        .context("trigger account")?;
                    let client_id = record
                        .payload
                        .get("clientOrderId")
                        .and_then(Value::as_str)
                        .context("trigger id")?;
                    self.triggers.remove(&trigger_key(account, client_id));
                }
                _ => {}
            }
        }
        Ok(())
    }
}

fn trigger_key(account: &str, client_order_id: &str) -> (String, String) {
    (account.to_lowercase(), client_order_id.to_lowercase())
}

#[derive(Clone)]
pub struct AppState {
    matcher: Arc<Mutex<Matcher>>,
    risk_token: Arc<str>,
    limiter: Arc<Mutex<RateLimiter>>,
}

pub fn router(matcher: Matcher, risk_token: String) -> Router {
    let state = AppState {
        matcher: Arc::new(Mutex::new(matcher)),
        risk_token: Arc::from(risk_token),
        limiter: Arc::new(Mutex::new(RateLimiter::from_env())),
    };
    Router::new()
        .route("/health", get(health))
        .route("/metrics", get(metrics))
        .route("/v1/book", get(book))
        .route("/v1/fills", get(fills))
        .route("/v1/orders", post(place))
        .route("/v1/orders/{account}", get(open_orders))
        .route("/v1/orders/{account}/{client_id}", delete(cancel))
        .route("/v1/triggers", post(place_trigger))
        .route("/v1/triggers/{account}", get(read_triggers))
        .route("/v1/triggers/{account}/{client_id}", delete(cancel_trigger))
        .route("/v1/risk/{account}", get(read_risk).put(update_risk))
        .route("/ws", get(ws))
        .layer(cors_layer())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// Exposure invariant: the matcher binds to loopback and browsers reach it through the
/// web proxy (same-origin). Direct cross-origin access is limited to the local dev origins
/// unless MATCHER_CORS_ORIGINS overrides the list.
fn cors_layer() -> CorsLayer {
    let origins: Vec<HeaderValue> = env::var("MATCHER_CORS_ORIGINS")
        .unwrap_or_else(|_| "http://127.0.0.1:5173,http://localhost:5173".to_owned())
        .split(',')
        .filter_map(|origin| origin.trim().parse().ok())
        .collect();
    CorsLayer::new()
        .allow_origin(origins)
        .allow_methods(Any)
        .allow_headers(Any)
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    let matcher = state.matcher.lock().await;
    Json(json!({
        "status":"ok",
        "journal": matcher.journal.path(),
        "bookSequence": matcher.book.snapshot(0).sequence,
    }))
}

async fn metrics(State(state): State<AppState>) -> impl IntoResponse {
    let matcher = state.matcher.lock().await;
    let snapshot = matcher.book.snapshot(0);
    let body = format!(
        "# TYPE templars_matcher_book_sequence gauge\ntemplars_matcher_book_sequence {}\n\
# TYPE templars_matcher_fills_total gauge\ntemplars_matcher_fills_total {}\n\
# TYPE templars_matcher_risk_accounts gauge\ntemplars_matcher_risk_accounts {}\n",
        snapshot.sequence,
        matcher.fills.len(),
        matcher.risk.len()
    );
    ([("content-type", "text/plain; version=0.0.4")], body)
}

async fn book(State(state): State<AppState>) -> Json<BookSnapshot> {
    Json(state.matcher.lock().await.book.snapshot(50))
}

async fn fills(State(state): State<AppState>) -> Json<Vec<MatchFill>> {
    Json(state.matcher.lock().await.fills.clone())
}

async fn place(
    State(state): State<AppState>,
    Json(order): Json<SignedOrder>,
) -> Result<Json<Vec<MatchFill>>, ApiError> {
    state.limiter.lock().await.check(&order.account)?;
    Ok(Json(state.matcher.lock().await.place(order)?))
}

async fn open_orders(
    State(state): State<AppState>,
    Path(account): Path<String>,
) -> Json<Vec<crate::book::OpenOrder>> {
    Json(state.matcher.lock().await.book.open_orders(&account))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelBody {
    timestamp: u64,
    signature: String,
}

async fn place_trigger(
    State(state): State<AppState>,
    Json(trigger): Json<TriggerOrder>,
) -> Result<StatusCode, ApiError> {
    state.limiter.lock().await.check(&trigger.order.account)?;
    state.matcher.lock().await.place_trigger(trigger)?;
    Ok(StatusCode::CREATED)
}

async fn read_triggers(
    State(state): State<AppState>,
    Path(account): Path<String>,
) -> Json<Vec<TriggerOrder>> {
    Json(state.matcher.lock().await.triggers_for(&account))
}

async fn cancel_trigger(
    State(state): State<AppState>,
    Path((account, client_id)): Path<(String, String)>,
    Json(body): Json<CancelBody>,
) -> Result<StatusCode, ApiError> {
    state.limiter.lock().await.check(&account)?;
    state.matcher.lock().await.cancel_trigger(SignedCancel {
        account,
        client_order_id: client_id,
        timestamp: body.timestamp,
        signature: body.signature,
    })?;
    Ok(StatusCode::NO_CONTENT)
}

async fn cancel(
    State(state): State<AppState>,
    Path((account, client_id)): Path<(String, String)>,
    Json(body): Json<CancelBody>,
) -> Result<StatusCode, ApiError> {
    state.limiter.lock().await.check(&account)?;
    state.matcher.lock().await.cancel_signed(SignedCancel {
        account,
        client_order_id: client_id,
        timestamp: body.timestamp,
        signature: body.signature,
    })?;
    Ok(StatusCode::NO_CONTENT)
}

async fn update_risk(
    State(state): State<AppState>,
    Path(account): Path<String>,
    headers: HeaderMap,
    Json(snapshot): Json<RiskSnapshot>,
) -> Result<StatusCode, ApiError> {
    let authorized = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .is_some_and(|value| value == &*state.risk_token);
    if !authorized {
        return Err(ApiError::Unauthorized);
    }
    let mut matcher = state.matcher.lock().await;
    let mark = snapshot.mark_price;
    let key = account.to_lowercase();
    // mirror the account's session-key delegations for signature checks
    let delegates: HashSet<String> = snapshot
        .approved_signers
        .iter()
        .map(|signer| signer.to_lowercase())
        .collect();
    if delegates.is_empty() {
        matcher.delegations.remove(&key);
    } else {
        matcher.delegations.insert(key.clone(), delegates);
    }
    matcher.risk.insert(key, snapshot);
    // every snapshot carries the oracle mark — drive trigger promotion off it
    matcher.note_mark(mark);
    Ok(StatusCode::NO_CONTENT)
}

async fn read_risk(
    State(state): State<AppState>,
    Path(account): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Option<RiskSnapshot>>, ApiError> {
    let authorized = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .is_some_and(|value| value == &*state.risk_token);
    if !authorized {
        return Err(ApiError::Unauthorized);
    }
    Ok(Json(
        state
            .matcher
            .lock()
            .await
            .risk
            .get(&account.to_lowercase())
            .cloned(),
    ))
}

async fn ws(ws: WebSocketUpgrade, State(state): State<AppState>) -> impl IntoResponse {
    let receiver = state.matcher.lock().await.events.subscribe();
    ws.on_upgrade(move |socket| websocket(socket, receiver))
}

async fn websocket(mut socket: WebSocket, mut receiver: broadcast::Receiver<EngineEvent>) {
    while let Ok(event) = receiver.recv().await {
        let Ok(payload) = serde_json::to_string(&event) else {
            continue;
        };
        if socket.send(Message::Text(payload.into())).await.is_err() {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
    use tempfile::tempdir;
    use tower::ServiceExt;

    fn test_router() -> Router {
        let directory = tempdir().expect("temp directory").keep();
        let matcher = Matcher::open(
            "0x0000000000000000000000000000000000000001",
            directory.join("journal.jsonl"),
        )
        .expect("matcher");
        router(
            matcher,
            "test-risk-token-with-at-least-32-characters".to_owned(),
        )
    }

    #[tokio::test]
    async fn trigger_orders_promote_on_mark_cross() {
        use crate::domain::{
            RiskSnapshot, SignedOrder, TimeInForce, TriggerDirection, TriggerOrder, unix_time,
        };
        let directory = tempdir().expect("temp directory").keep();
        // domain matches the ethers-signed vector below
        let mut matcher = Matcher::open(
            "0xA4AD4f68d0b91CFD19687c881e50f3A00242828c",
            directory.join("journal.jsonl"),
        )
        .expect("matcher");
        let order = SignedOrder {
            account: "0x14791697260E4c9A71f18484C9f997B308e59325".to_owned(),
            market_id: crate::domain::MARKET_ID.to_owned(),
            quantity: 2_000_000_000_000_000_000,
            limit_price: 50_000_000_000_000_000_000_000,
            nonce: 7,
            expiry: 3_000_000_000,
            max_fee_rate: 500_000_000_000_000,
            reduce_only: false,
            client_order_id:
                "0x0000000000000000000000000000000000000000000000000000000000000077".to_owned(),
            signature: "0x613f726429dbb2a8ab800619e55276debc01b6d2b4364370e7fa61b3cf7184f3287eaf2df14b04f016dd9c488df350b89f6e3f8a8db696ed0faa98ca260209821b".to_owned(),
            time_in_force: TimeInForce::Gtc,
            post_only: false,
        };
        matcher
            .place_trigger(TriggerOrder {
                order: order.clone(),
                trigger_price: 60_000_000_000_000_000_000_000,
                direction: TriggerDirection::Below,
            })
            .expect("trigger accepted");
        assert_eq!(matcher.triggers_for(&order.account).len(), 1);

        // fresh risk snapshot so the promoted order passes the pre-trade check
        matcher.risk.insert(
            order.account.to_lowercase(),
            RiskSnapshot {
                collateral_usdc: 1_000_000_000_000,
                position_size: 0,
                mark_price: 61_000_000_000_000_000_000_000,
                initial_margin_rate: 100_000_000_000_000_000,
                updated_at: unix_time(),
                approved_signers: Vec::new(),
            },
        );
        // mark above the trigger: stays armed
        matcher.note_mark(61_000_000_000_000_000_000_000);
        assert_eq!(matcher.triggers_for(&order.account).len(), 1);
        // mark crosses below: promoted into the book
        matcher.note_mark(59_000_000_000_000_000_000_000);
        assert_eq!(matcher.triggers_for(&order.account).len(), 0);
        assert_eq!(matcher.book.open_orders(&order.account).len(), 1);
    }

    #[tokio::test]
    async fn cancel_requires_valid_owner_signature() {
        // fresh timestamp so the expiry window passes and the signature check is exercised
        let body = format!(
            r#"{{"timestamp":{},"signature":"0x{}"}}"#,
            crate::domain::unix_time(),
            "11".repeat(65),
        );
        let response = test_router()
            .oneshot(
                Request::delete(
                    "/v1/orders/0x14791697260E4c9A71f18484C9f997B308e59325/0x0000000000000000000000000000000000000000000000000000000000000042",
                )
                .header("content-type", "application/json")
                .body(Body::from(body))
                .expect("request"),
            )
            .await
            .expect("response");
        // garbage signature must be rejected before the book is even consulted
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn rate_limiter_enforces_burst_and_refill() {
        let mut limiter = RateLimiter {
            per_second: 1.0,
            burst: 2.0,
            global_per_second: 100.0,
            global_burst: 100.0,
            buckets: HashMap::new(),
        };
        assert!(limiter.check("0xAA").is_ok());
        assert!(limiter.check("0xaa").is_ok()); // case-insensitive key
        assert!(matches!(limiter.check("0xAA"), Err(ApiError::RateLimited)));
        // an unrelated account still has its own budget
        assert!(limiter.check("0xBB").is_ok());
    }

    #[tokio::test]
    async fn risk_snapshot_endpoint_requires_bearer_token() {
        let body = r#"{"collateralUsdc":"1000000000","positionSize":"0","markPrice":"50000000000000000000000","initialMarginRate":"100000000000000000","updatedAt":1}"#;
        let unauthorized = test_router()
            .oneshot(
                Request::put("/v1/risk/0x0000000000000000000000000000000000000002")
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);

        let authorized = test_router()
            .oneshot(
                Request::put("/v1/risk/0x0000000000000000000000000000000000000002")
                    .header("content-type", "application/json")
                    .header(
                        "authorization",
                        "Bearer test-risk-token-with-at-least-32-characters",
                    )
                    .body(Body::from(body))
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(authorized.status(), StatusCode::NO_CONTENT);
    }
}
