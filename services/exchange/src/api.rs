use crate::{
    book::{BookError, BookSnapshot, OrderBook},
    domain::{MatchFill, OrderVerifier, RiskSnapshot, SignedOrder, VerifiedOrder},
    journal::{Journal, JournalRecord},
};
use anyhow::{Context, Result};
use axum::{
    Json, Router,
    extract::{
        Path, State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Arc,
};
use thiserror::Error;
use tokio::sync::{Mutex, broadcast};
use tower_http::{cors::CorsLayer, trace::TraceLayer};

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
            Self::Book(BookError::OrderNotFound) => StatusCode::NOT_FOUND,
            Self::Book(BookError::DuplicateOrder) => StatusCode::CONFLICT,
            Self::Journal(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        (status, Json(json!({"error": self.to_string()}))).into_response()
    }
}

pub struct Matcher {
    verifier: OrderVerifier,
    journal: Journal,
    book: OrderBook,
    risk: HashMap<String, RiskSnapshot>,
    seen_nonces: HashSet<(String, u64)>,
    seen_client_ids: HashSet<(String, String)>,
    fills: Vec<MatchFill>,
    events: broadcast::Sender<EngineEvent>,
}

impl Matcher {
    pub fn open(verifying_contract: &str, journal_path: PathBuf) -> Result<Self> {
        let verifier =
            OrderVerifier::new(verifying_contract).context("invalid verifying contract")?;
        let (journal, records) = Journal::open(journal_path)?;
        let (events, _) = broadcast::channel(1024);
        let mut matcher = Self {
            verifier,
            journal,
            book: OrderBook::default(),
            risk: HashMap::new(),
            seen_nonces: HashSet::new(),
            seen_client_ids: HashSet::new(),
            fills: Vec::new(),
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
        let verified_pre = self.verifier.verify(order.clone(), 0).map_err(|e| {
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
        if !snapshot.accepts(&order, 5) {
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
                _ => {}
            }
        }
        Ok(())
    }
}

#[derive(Clone)]
pub struct AppState {
    matcher: Arc<Mutex<Matcher>>,
    risk_token: Arc<str>,
}

pub fn router(matcher: Matcher, risk_token: String) -> Router {
    let state = AppState {
        matcher: Arc::new(Mutex::new(matcher)),
        risk_token: Arc::from(risk_token),
    };
    Router::new()
        .route("/health", get(health))
        .route("/metrics", get(metrics))
        .route("/v1/book", get(book))
        .route("/v1/fills", get(fills))
        .route("/v1/orders", post(place))
        .route("/v1/orders/{account}", get(open_orders))
        .route("/v1/orders/{account}/{client_id}", delete(cancel))
        .route("/v1/risk/{account}", get(read_risk).put(update_risk))
        .route("/ws", get(ws))
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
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
    Ok(Json(state.matcher.lock().await.place(order)?))
}

async fn open_orders(
    State(state): State<AppState>,
    Path(account): Path<String>,
) -> Json<Vec<crate::book::OpenOrder>> {
    Json(state.matcher.lock().await.book.open_orders(&account))
}

async fn cancel(
    State(state): State<AppState>,
    Path((account, client_id)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    state.matcher.lock().await.cancel(&account, &client_id)?;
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
    state
        .matcher
        .lock()
        .await
        .risk
        .insert(account.to_lowercase(), snapshot);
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
