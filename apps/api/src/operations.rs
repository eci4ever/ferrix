//! Installation operations and outbound delivery. No user content is sent unless configured.
mod disk;
pub(crate) mod platform_backup;
pub(crate) mod webhooks;
use crate::{ApiError, AppState};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use rand::RngCore;
pub(crate) fn crypt(
    state: &AppState,
    purpose: &str,
    bytes: &[u8],
    encrypt: bool,
) -> Result<Vec<u8>, ApiError> {
    let failure = || {
        ApiError(
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            "Could not protect operation credentials.",
        )
    };
    let cipher = XChaCha20Poly1305::new((&state.auth.key).into());
    if encrypt {
        let mut nonce = [0; 24];
        rand::rngs::OsRng.fill_bytes(&mut nonce);
        let body = cipher
            .encrypt(
                XNonce::from_slice(&nonce),
                Payload {
                    msg: bytes,
                    aad: purpose.as_bytes(),
                },
            )
            .map_err(|_| failure())?;
        Ok([nonce.to_vec(), body].concat())
    } else {
        if bytes.len() < 40 {
            return Err(failure());
        }
        cipher
            .decrypt(
                XNonce::from_slice(&bytes[..24]),
                Payload {
                    msg: &bytes[24..],
                    aad: purpose.as_bytes(),
                },
            )
            .map_err(|_| failure())
    }
}
pub(crate) fn routes() -> axum::Router<AppState> {
    webhooks::routes()
        .merge(disk::routes())
        .merge(platform_backup::routes())
}
pub(crate) async fn run(state: AppState, stop: tokio::sync::watch::Receiver<bool>) {
    tokio::join!(
        disk_loop(state.clone(), stop.clone()),
        webhook_loop(state.clone(), stop.clone()),
        crate::deployments::run_service_schedule_worker(state, stop)
    );
}
async fn disk_loop(state: AppState, mut stop: tokio::sync::watch::Receiver<bool>) {
    loop {
        if *stop.borrow() {
            return;
        }
        tokio::select! {result=disk::sample(&state)=>{if result.is_err(){tracing::debug!("Disk capacity collection unavailable");}},_=stop.changed()=>return}
        tokio::select! {_=tokio::time::sleep(std::time::Duration::from_secs(15))=>{},_=stop.changed()=>return}
    }
}
async fn webhook_loop(state: AppState, mut stop: tokio::sync::watch::Receiver<bool>) {
    loop {
        if *stop.borrow() {
            return;
        }
        tokio::select! {result=webhooks::deliver(&state)=>{if result.is_err(){tracing::debug!("Webhook delivery queue unavailable");}},_=stop.changed()=>return}
        tokio::select! {_=tokio::time::sleep(std::time::Duration::from_secs(15))=>{},_=stop.changed()=>return}
    }
}
