use anyhow::Context;
use std::{env, net::SocketAddr, path::PathBuf};
use templars_exchange_service::api::{Matcher, router};
use tracing::info;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();
    let verifying_contract = env::var("SETTLEMENT_ENGINE_ADDRESS")
        .unwrap_or_else(|_| "0x0000000000000000000000000000000000000001".to_owned());
    let journal_path = env::var("JOURNAL_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("data/matcher-journal.jsonl"));
    let bind = env::var("MATCHER_BIND").unwrap_or_else(|_| "127.0.0.1:8080".to_owned());
    let risk_token = env::var("RISK_API_TOKEN").context("RISK_API_TOKEN is required")?;
    anyhow::ensure!(
        risk_token.len() >= 32,
        "RISK_API_TOKEN must be at least 32 characters"
    );
    let address: SocketAddr = bind.parse().context("MATCHER_BIND must be host:port")?;
    // Exposure invariant (docs/threat-model.md): the matcher stays on loopback; the LAN
    // reaches it only through the web proxy. Refuse anything else unless explicitly forced.
    anyhow::ensure!(
        address.ip().is_loopback() || env::var("MATCHER_ALLOW_NONLOCAL").as_deref() == Ok("1"),
        "MATCHER_BIND {address} is not loopback; set MATCHER_ALLOW_NONLOCAL=1 to override"
    );
    let matcher = Matcher::open(&verifying_contract, journal_path)?;
    let listener = tokio::net::TcpListener::bind(address).await?;
    info!(%address, "matcher listening");
    axum::serve(listener, router(matcher, risk_token)).await?;
    Ok(())
}
