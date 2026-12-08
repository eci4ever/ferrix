//! Fixed provider endpoints and identity verification; no provider tokens are stored.
use super::*;
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header, jwk::JwkSet};
pub(super) struct VerifiedAccount {
    pub(super) sub: String,
    pub(super) email: String,
}
#[derive(Clone, Deserialize)]
struct GoogleClaims {
    #[serde(rename = "iss")]
    _issuer: String,
    sub: String,
    email: String,
    email_verified: bool,
    nonce: String,
    iat: u64,
    #[serde(default)]
    azp: Option<String>,
    aud: Value,
}
pub(super) fn validate_token(
    raw: &str,
    keys: &JwkSet,
    client: &str,
    nonce_hash: &str,
) -> Result<VerifiedAccount, ApiError> {
    let header = decode_header(raw).map_err(|_| invalid())?;
    if header.alg != Algorithm::RS256 {
        return Err(invalid());
    }
    let key = keys
        .find(header.kid.as_deref().ok_or_else(invalid)?)
        .ok_or_else(invalid)?;
    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
    validation.set_audience(&[client]);
    validation.set_issuer(&["https://accounts.google.com", "accounts.google.com"]);
    validation.leeway = 30;
    let claims = decode::<GoogleClaims>(
        raw,
        &DecodingKey::from_jwk(key).map_err(|_| invalid())?,
        &validation,
    )
    .map_err(|_| invalid())?
    .claims;
    if claims.sub.is_empty()
        || claims.sub.len() > 255
        || !claims.email_verified
        || claims.iat > Utc::now().timestamp().max(0) as u64 + 60
        || (claims.aud.as_array().is_some_and(|aud| aud.len() > 1) && claims.azp.is_none())
        || claims.azp.as_deref().is_some_and(|azp| azp != client)
        || !security::equal(digest(&claims.nonce).as_bytes(), nonce_hash.as_bytes())
    {
        return Err(invalid());
    }
    accounts::email(&claims.email)?;
    Ok(VerifiedAccount {
        sub: claims.sub,
        email: claims.email,
    })
}
async fn bounded_json(mut response: reqwest::Response) -> Result<Value, ApiError> {
    if !response.status().is_success() {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| invalid())? {
        if bytes.len() + chunk.len() > 64 * 1024 {
            return Err(invalid());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| invalid())
}
pub(super) async fn exchange(
    provider: Provider,
    config: &Config,
    redirect: &str,
    code: &str,
    verifier: &str,
    nonce: &str,
) -> Result<VerifiedAccount, ApiError> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|_| internal())?;
    if provider == Provider::Github {
        return github_identity(&client, config, redirect, code, verifier).await;
    }
    let result = bounded_json(
        client
            .post("https://oauth2.googleapis.com/token")
            .form(&[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("client_id", config.client_id.as_str()),
                ("client_secret", config.client_secret.as_str()),
                ("redirect_uri", redirect),
                ("code_verifier", verifier),
            ])
            .send()
            .await
            .map_err(|_| invalid())?,
    )
    .await?;
    let raw = result["id_token"]
        .as_str()
        .filter(|v| v.len() <= 32 * 1024)
        .ok_or_else(invalid)?;
    let keys = bounded_json(
        client
            .get("https://www.googleapis.com/oauth2/v3/certs")
            .send()
            .await
            .map_err(|_| invalid())?,
    )
    .await?;
    validate_token(
        raw,
        &serde_json::from_value(keys).map_err(|_| invalid())?,
        &config.client_id,
        nonce,
    )
}

async fn github_identity(
    client: &reqwest::Client,
    config: &Config,
    redirect: &str,
    code: &str,
    verifier: &str,
) -> Result<VerifiedAccount, ApiError> {
    let result = bounded_json(
        client
            .post("https://github.com/login/oauth/access_token")
            .header("Accept", "application/json")
            .form(&[
                ("client_id", config.client_id.as_str()),
                ("client_secret", config.client_secret.as_str()),
                ("code", code),
                ("redirect_uri", redirect),
                ("code_verifier", verifier),
            ])
            .send()
            .await
            .map_err(|_| invalid())?,
    )
    .await?;
    if result.get("error").is_some() || result["token_type"].as_str() != Some("bearer") {
        return Err(invalid());
    }
    let token = result["access_token"]
        .as_str()
        .filter(|v| !v.is_empty() && v.len() <= 4096)
        .ok_or_else(invalid)?;
    let request = |url| {
        client
            .get(url)
            .bearer_auth(token)
            .header("User-Agent", "Ferrix")
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
    };
    let user = bounded_json(
        request("https://api.github.com/user")
            .send()
            .await
            .map_err(|_| invalid())?,
    )
    .await?;
    let emails = bounded_json(
        request("https://api.github.com/user/emails?per_page=100")
            .send()
            .await
            .map_err(|_| invalid())?,
    )
    .await?;
    github_claims(&user, &emails)
}
pub(super) fn github_claims(user: &Value, emails: &Value) -> Result<VerifiedAccount, ApiError> {
    let subject = user["id"]
        .as_u64()
        .filter(|id| *id > 0)
        .ok_or_else(invalid)?
        .to_string();
    let email = emails
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .find(|email| email["primary"] == true && email["verified"] == true)
        .and_then(|email| email["email"].as_str())
        .ok_or_else(invalid)?;
    accounts::email(email)?;
    Ok(VerifiedAccount {
        sub: subject,
        email: email.to_owned(),
    })
}
