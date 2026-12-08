//! Social authorization-code sign-in for explicitly linked, invitation-created accounts.
//! Provider tokens/codes are never persisted or returned to the browser.
use super::*;
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Redirect, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::FromRow;
use uuid::Uuid;

mod providers;
use providers::{VerifiedAccount, exchange};
#[cfg(test)]
mod tests;
#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Provider {
    Google,
    Github,
}
impl Provider {
    fn name(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::Github => "github",
        }
    }
    fn callback(self, state: &AppState) -> String {
        format!(
            "{}/api/v1/auth/social/{}/callback",
            state.auth.origin,
            self.name()
        )
    }
}
struct Config {
    client_id: String,
    client_secret: String,
}
async fn config(state: &AppState, provider: Provider) -> Result<(i64, Config), ApiError> {
    let (revision, value) = platform_settings::read(state, "social").await?;
    let prefix = provider.name();
    let client_id = value[format!("{prefix}_client_id")]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    let client_secret = value[format!("{prefix}_client_secret")]
        .as_str()
        .unwrap_or_default()
        .to_owned();
    if value[format!("{prefix}_enabled")].as_bool() != Some(true)
        || client_id.is_empty()
        || client_secret.is_empty()
    {
        return Err(bad("Social sign-in is not enabled. Use your password."));
    }
    Ok((
        revision,
        Config {
            client_id,
            client_secret,
        },
    ))
}
fn cookie(state: &AppState, provider: Provider, proof: &str, age: i64) -> String {
    state.auth.cookie(proof, age).replacen(
        &state.auth.cookie_name,
        &format!("{}_{}", state.auth.cookie_name, provider.name()),
        1,
    )
}
fn private(response: &mut Response) {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
        .headers_mut()
        .insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
}
pub(super) async fn status(State(state): State<AppState>) -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(
            json!({"google":config(&state,Provider::Google).await.is_ok(),"github":config(&state,Provider::Github).await.is_ok()}),
        ),
    )
}
pub(super) async fn account(
    State(state): State<AppState>,
    id: Identity,
) -> Result<impl IntoResponse, ApiError> {
    let mut result = json!({});
    for provider in [Provider::Google, Provider::Github] {
        let email: Option<String> = sqlx::query_scalar(
            "SELECT email FROM auth_social_accounts WHERE user_id=$1 AND provider=$2",
        )
        .bind(id.user_id)
        .bind(provider.name())
        .fetch_optional(&state.pool)
        .await?;
        result[provider.name()] = json!({"enabled":config(&state,provider).await.is_ok(),"linked":email.is_some(),"email":email});
    }
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(result)))
}
pub(super) async fn start(
    Path(provider): Path<Provider>,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if sessions::resolve(&state, &headers).await.is_ok() {
        return Err(bad("Link your provider from Security while signed in."));
    }
    begin(&state, &headers, provider, None).await
}
pub(super) async fn link(
    Path(provider): Path<Provider>,
    State(state): State<AppState>,
    headers: HeaderMap,
    id: Identity,
) -> Result<Response, ApiError> {
    id.fresh()?;
    begin(&state, &headers, provider, Some(id)).await
}
async fn begin(
    state: &AppState,
    headers: &HeaderMap,
    provider: Provider,
    identity: Option<Identity>,
) -> Result<Response, ApiError> {
    accounts::throttle(
        &state.pool,
        &format!(
            "social-start:{}",
            headers
                .get("x-ferrix-peer")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("local")
        ),
        20,
    )
    .await?;
    let (revision, config) = config(state, provider).await?;
    let id = Uuid::new_v4();
    let state_token = token();
    let proof = token();
    let verifier = token();
    let nonce = token();
    let encrypted = security::encrypt(state, id, verifier.as_bytes())?;
    let mut tx = state.pool.begin().await?;
    if let Some(identity) = &identity {
        management::authorize(&mut tx, identity, "member").await?;
    }
    sqlx::query("DELETE FROM auth_social_flows WHERE browser_hash=$1")
        .bind(digest(
            &sessions::named_cookie_token(
                headers,
                &format!("{}_{}", state.auth.cookie_name, provider.name()),
            )
            .unwrap_or_default(),
        ))
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO auth_social_flows(provider,id,state_hash,browser_hash,verifier_cipher,nonce_hash,settings_revision,user_id,session_id) VALUES($9,$1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(id).bind(digest(&state_token)).bind(digest(&proof)).bind(encrypted).bind(digest(&nonce)).bind(revision).bind(identity.as_ref().map(|v|v.user_id)).bind(identity.as_ref().map(|v|v.session_id)).bind(provider.name()).execute(&mut *tx).await?;
    tx.commit().await?;
    let mut url = url::Url::parse(match provider {
        Provider::Google => "https://accounts.google.com/o/oauth2/v2/auth",
        Provider::Github => "https://github.com/login/oauth/authorize",
    })
    .unwrap();
    url.query_pairs_mut().extend_pairs([
        ("client_id", config.client_id.as_str()),
        ("redirect_uri", provider.callback(state).as_str()),
        ("response_type", "code"),
        (
            "scope",
            match provider {
                Provider::Google => "openid email",
                Provider::Github => "read:user user:email",
            },
        ),
        ("state", state_token.as_str()),
        (
            "code_challenge",
            URL_SAFE_NO_PAD
                .encode(Sha256::digest(verifier.as_bytes()))
                .as_str(),
        ),
        ("code_challenge_method", "S256"),
        ("prompt", "select_account"),
    ]);
    match provider {
        Provider::Google => {
            url.query_pairs_mut().append_pair("nonce", &nonce);
        }
        Provider::Github => {
            url.query_pairs_mut().append_pair("allow_signup", "false");
        }
    }
    let mut response = Json(json!({"url":url.as_str()})).into_response();
    response.headers_mut().append(
        header::SET_COOKIE,
        cookie(state, provider, &proof, 600).parse().unwrap(),
    );
    private(&mut response);
    Ok(response)
}
#[derive(Deserialize)]
pub(super) struct Callback {
    state: Option<String>,
    code: Option<String>,
    error: Option<String>,
}
#[derive(FromRow)]
struct Flow {
    id: Uuid,
    verifier_cipher: Vec<u8>,
    nonce_hash: String,
    settings_revision: i64,
    user_id: Option<Uuid>,
    session_id: Option<Uuid>,
}
async fn consume(
    state: &AppState,
    headers: &HeaderMap,
    provider: Provider,
    value: &str,
) -> Result<Flow, ApiError> {
    if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    let proof = sessions::named_cookie_token(
        headers,
        &format!("{}_{}", state.auth.cookie_name, provider.name()),
    )
    .ok_or_else(invalid)?;
    sqlx::query_as("DELETE FROM auth_social_flows WHERE state_hash=$1 AND browser_hash=$2 AND provider=$3 AND expires_at>now() RETURNING id,verifier_cipher,nonce_hash,settings_revision,user_id,session_id")
        .bind(digest(value)).bind(digest(&proof)).bind(provider.name()).fetch_optional(&state.pool).await?.ok_or_else(invalid)
}
pub(super) async fn callback(
    Path(provider): Path<Provider>,
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<Callback>,
) -> Response {
    let result = complete(&state, &headers, provider, query).await;
    // Provider error details and codes must not become URLs, logs or browser messages.
    let mut response = match result {
        Ok(response) => response,
        Err(_) => Redirect::to(if sessions::resolve(&state, &headers).await.is_ok() {
            "/security?social=failed"
        } else {
            "/login?social=failed"
        })
        .into_response(),
    };
    response.headers_mut().append(
        header::SET_COOKIE,
        cookie(&state, provider, "", 0).parse().unwrap(),
    );
    private(&mut response);
    response
}
async fn complete(
    state: &AppState,
    headers: &HeaderMap,
    provider: Provider,
    query: Callback,
) -> Result<Response, ApiError> {
    let flow = consume(
        state,
        headers,
        provider,
        query.state.as_deref().ok_or_else(invalid)?,
    )
    .await?;
    if query.error.is_some() {
        return Err(invalid());
    }
    let code = query
        .code
        .filter(|v| !v.is_empty() && v.len() <= 4096)
        .ok_or_else(invalid)?;
    let (revision, config) = config(state, provider).await?;
    if revision != flow.settings_revision {
        return Err(invalid());
    }
    let verifier = String::from_utf8(security::decrypt(state, flow.id, &flow.verifier_cipher)?)
        .map_err(|_| internal())?;
    let claims = exchange(
        provider,
        &config,
        &provider.callback(state),
        &code,
        &verifier,
        &flow.nonce_hash,
    )
    .await?;
    finish(state, headers, provider, &flow, &claims).await
}
pub(super) async fn mark_session(
    tx: &mut sqlx::PgConnection,
    token: &str,
    method: &str,
) -> Result<(), ApiError> {
    // Social authentication does not satisfy Ferrix's password-verification gate.
    sqlx::query("UPDATE auth_sessions SET auth_method=$2,authenticated_at=now()-interval '16 minutes' WHERE token_hash=$1").bind(digest(token)).bind(method).execute(tx).await?;
    Ok(())
}
async fn finish(
    state: &AppState,
    headers: &HeaderMap,
    provider: Provider,
    flow: &Flow,
    claims: &VerifiedAccount,
) -> Result<Response, ApiError> {
    // Resolve before taking a transaction: callbacks must not need a second pool
    // connection while holding the shared administration lock. Linking authority
    // is rechecked on this transaction after acquiring the lock below.
    let browser_identity = sessions::resolve(state, headers).await.ok();
    let mut tx = state.pool.begin().await?;
    management::lock(&mut tx).await?;
    let revision: Option<i64> = sqlx::query_scalar(
        "SELECT revision FROM platform_settings WHERE section='social' FOR SHARE",
    )
    .fetch_optional(&mut *tx)
    .await?;
    if revision.unwrap_or(0) != flow.settings_revision {
        return Err(invalid());
    }
    if let Some(user) = flow.user_id {
        let identity = browser_identity.as_ref().ok_or_else(invalid)?;
        if identity.user_id != user || Some(identity.session_id) != flow.session_id {
            return Err(invalid());
        }
        management::authorize(&mut tx, identity, "member").await?;
        sqlx::query("SELECT id FROM auth_users WHERE id=$1 FOR UPDATE")
            .bind(user)
            .execute(&mut *tx)
            .await?;
        let exists:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM auth_social_accounts WHERE provider=$3 AND (user_id=$1 OR subject=$2))").bind(user).bind(&claims.sub).bind(provider.name()).fetch_one(&mut *tx).await?;
        if exists {
            return Err(bad(
                "A provider account is already linked. Disconnect it before linking another.",
            ));
        }
        sqlx::query(
            "INSERT INTO auth_social_accounts(user_id,subject,email,provider) VALUES($1,$2,$3,$4)",
        )
        .bind(user)
        .bind(&claims.sub)
        .bind(&claims.email)
        .bind(provider.name())
        .execute(&mut *tx)
        .await?;
        log(
            &mut tx,
            user,
            identity.organization_id,
            &format!("{}.linked", provider.name()),
        )
        .await?;
        tx.commit().await?;
        return Ok(Redirect::to("/security?social=linked").into_response());
    }
    if browser_identity.is_some() {
        return Err(invalid());
    }
    // Stable provider subject is the only login mapping. No email auto-link or user creation.
    let user: Uuid = sqlx::query_scalar(
        "SELECT user_id FROM auth_social_accounts WHERE subject=$1 AND provider=$2",
    )
    .bind(&claims.sub)
    .bind(provider.name())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(invalid)?;
    let current:Option<(String,bool)>=sqlx::query_as("SELECT password_hash,auth_user_banned(banned,ban_expires_at) FROM auth_users WHERE id=$1 FOR UPDATE").bind(user).fetch_optional(&mut *tx).await?;
    let (password, banned) = current.ok_or_else(invalid)?;
    if banned {
        return Err(invalid());
    }
    let org:Uuid=sqlx::query_scalar("SELECT organization_id FROM auth_members WHERE user_id=$1 ORDER BY organization_id LIMIT 1").bind(user).fetch_optional(&mut *tx).await?.ok_or_else(invalid)?;
    let factor: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT secret FROM auth_mfa WHERE user_id=$1 AND enabled")
            .bind(user)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some(factor) = factor {
        log(
            &mut tx,
            user,
            org,
            &format!("{}.mfa_required", provider.name()),
        )
        .await?;
        let mut response =
            login::begin_with_method(&mut tx, state, user, &password, &factor, provider.name())
                .await?;
        *response.status_mut() = StatusCode::SEE_OTHER;
        response
            .headers_mut()
            .insert(header::LOCATION, "/login?social=mfa".parse().unwrap());
        tx.commit().await?;
        return Ok(response);
    }
    let token = sessions::issue(&mut tx, user, org, headers).await?;
    mark_session(&mut tx, &token, provider.name()).await?;
    log(
        &mut tx,
        user,
        org,
        &format!("{}.authenticated", provider.name()),
    )
    .await?;
    tx.commit().await?;
    let mut response = sessions::signed_in(state, &token);
    *response.status_mut() = StatusCode::SEE_OTHER;
    response
        .headers_mut()
        .insert(header::LOCATION, "/dashboard".parse().unwrap());
    Ok(response)
}
pub(super) async fn unlink(
    Path(provider): Path<Provider>,
    State(state): State<AppState>,
    id: Identity,
) -> Result<Response, ApiError> {
    let mut tx = state.pool.begin().await?;
    management::authorize(&mut tx, &id, "member").await?;
    // Match MFA verification's challenge-before-user row lock order.
    sqlx::query("DELETE FROM auth_login_challenges WHERE user_id=$1 AND auth_method=$2")
        .bind(id.user_id)
        .bind(provider.name())
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT id FROM auth_users WHERE id=$1 FOR UPDATE")
        .bind(id.user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM auth_social_accounts WHERE user_id=$1 AND provider=$2")
        .bind(id.user_id)
        .bind(provider.name())
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM auth_social_flows WHERE user_id=$1 AND provider=$2")
        .bind(id.user_id)
        .bind(provider.name())
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM auth_sessions WHERE user_id=$1 AND auth_method=$2")
        .bind(id.user_id)
        .bind(provider.name())
        .execute(&mut *tx)
        .await?;
    log(
        &mut tx,
        id.user_id,
        id.organization_id,
        &format!("{}.unlinked", provider.name()),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
