//! Persistent installation ingress settings. Environment remains the initial fallback.
mod connector;
use super::*;
use crate::gateway::GatewaySettings;
use base64::Engine;
use std::time::Duration;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Config {
    pub gateway: GatewaySettings,
    #[serde(default)]
    pub tunnel_enabled: bool,
    #[serde(default)]
    pub tunnel_token: Option<String>,
}
pub(super) fn defaults() -> Value {
    json!(Config {
        gateway: GatewaySettings::from_env(),
        tunnel_enabled: false,
        tunnel_token: None
    })
}
fn bad(message: &'static str) -> ApiError {
    ApiError(StatusCode::UNPROCESSABLE_ENTITY, message)
}
pub(super) fn tunnel_id(token: &str) -> Result<String, ApiError> {
    if token.len() > 4096 || token.len() < 32 || token.bytes().any(|b| b.is_ascii_whitespace()) {
        return Err(bad("Enter a valid Cloudflare Tunnel connector token."));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(token)
        .map_err(|_| bad("Enter a Tunnel connector token, not a Cloudflare API token."))?;
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| bad("Enter a valid Cloudflare Tunnel connector token."))?;
    let id = value["t"]
        .as_str()
        .and_then(|t| uuid::Uuid::parse_str(t).ok())
        .ok_or_else(|| bad("The connector token must contain its tunnel ID."))?;
    if value["s"].as_str().is_none_or(|s| s.is_empty()) {
        return Err(bad("Enter a valid Cloudflare Tunnel connector token."));
    }
    Ok(id.to_string())
}
pub(super) fn prepare(values: Value, previous: &Value) -> Result<Value, ApiError> {
    let mut config: Config = serde_json::from_value(values).map_err(|_| invalid())?;
    secret(&mut config.tunnel_token, previous, "tunnel_token")?;
    config.gateway.build().map_err(|_| {
        bad("Check the domain mode, IP address, domain suffix, network and listener ports.")
    })?;
    if let Some(token) = &config.tunnel_token {
        tunnel_id(token)?;
    }
    if config.tunnel_enabled && (config.gateway.mode != "tunnel" || config.tunnel_token.is_none()) {
        return Err(bad(
            "Cloudflare Tunnel mode and a connector token are required before enabling the connector.",
        ));
    }
    if config.gateway.mode == "tunnel" && config.gateway.https_port != 443 {
        return Err(bad(
            "Public Cloudflare Tunnel URLs must use HTTPS port 443.",
        ));
    }
    Ok(json!(config))
}
pub(super) async fn read_config(state: &AppState) -> Result<(i64, Config), ApiError> {
    let (revision, value) = read(state, "ingress").await?;
    Ok((
        revision,
        serde_json::from_value(value).map_err(|_| internal())?,
    ))
}
pub async fn initialize(state: &AppState) -> Result<(), String> {
    let (revision, config) = read_config(state)
        .await
        .map_err(|_| "Could not load installation ingress settings.")?;
    state.gateway.apply(revision, config.gateway.build()?);
    Ok(())
}
pub(crate) async fn get(
    State(state): State<AppState>,
    id: Identity,
) -> Result<impl axum::response::IntoResponse, ApiError> {
    id.admin()?;
    let (revision, config) = read_config(&state).await?;
    let token_id = config.tunnel_token.as_deref().map(tunnel_id).transpose()?;
    let gateway = config.gateway.build().map_err(|_| internal())?;
    let example = gateway.url(crate::gateway::Resource::Application(uuid::Uuid::nil()));
    let status=tokio::time::timeout(Duration::from_secs(8),connector::status(&state,&config,revision)).await.unwrap_or_else(|_|json!({"state":"unavailable","message":"Docker status timed out. Refresh before retrying."}));
    let mut value = public(json!(config), revision);
    value["source"] = json!(if revision == 0 {
        "environment"
    } else {
        "platform_settings"
    });
    value["example_url"] = json!(example);
    value["tunnel_id"] = json!(token_id);
    value["connector"] = status;
    value["tunnel_rule"] = json!({"hostname":format!("*.{}",config.gateway.domain_suffix),"service":"http://proxy:8082"});
    value["listener_available"] = json!(std::env::var("FERRIX_WEBSITE_BIND").is_ok());
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(value)))
}
pub(super) async fn preflight(state: &AppState, config: &Config) -> Result<(), ApiError> {
    let original = GatewaySettings::from_env();
    if config.gateway.mode != "off" && config.gateway.network != original.network {
        return Err(bad(
            "Use the ingress network supplied by this installation, not another Compose project.",
        ));
    }
    if config.gateway.mode != "off" {
        if std::env::var("FERRIX_WEBSITE_BIND").is_err() {
            return Err(bad(
                "The private website listener is not running. Use the matching Ferrix production Compose release.",
            ));
        }
        connector::network(state, &config.gateway.network)
            .await
            .map_err(|_| {
                bad("Start the matching Caddy proxy and its project-owned ingress network first.")
            })?;
    }
    if config.tunnel_enabled {
        connector::check_proxy(state,&config.gateway.network).await.map_err(|_|bad("Update and reload the matching Ferrix Caddyfile first. The connector requires the private HTTP origin on port 8082. This port is never published to the host."))?;
    }
    Ok(())
}
pub async fn run_worker(state: AppState, mut shutdown: tokio::sync::watch::Receiver<bool>) {
    let mut interval = tokio::time::interval(Duration::from_secs(20));
    loop {
        tokio::select! {
            _=shutdown.changed()=>break,
            _=interval.tick()=>{
                let task=async {
                    let (revision,config)=read_config(&state).await.map_err(|_|())?;
                    state.gateway.apply(revision,config.gateway.build().map_err(|_|())?);
                    // Scope the reconciler lock to this database/schema, just like the settings.
                    let mut conn=state.pool.begin().await.map_err(|_|())?;
                    let locked:bool=sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(hashtextextended(current_database()||':'||current_schema()||':ingress-connector',0))").fetch_one(&mut *conn).await.map_err(|_|())?;
                    if !locked {return Ok::<_,()>(());}
                    let result=tokio::time::timeout(Duration::from_secs(150),connector::reconcile(&state,&config,revision)).await;
                    let _=conn.commit().await;
                    if !matches!(result,Ok(Ok(()))) { tracing::warn!("Ingress connector reconciliation needs attention; check Platform Settings"); }
                    Ok(())
                };
                tokio::select! { _=shutdown.changed()=>break, _=task=>{} }
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_and_redacts_tunnel_tokens() {
        let token = base64::engine::general_purpose::STANDARD.encode(
            json!({"t":"01234567-89ab-4def-8123-456789abcdef","s":"private-connector-secret"})
                .to_string(),
        );
        let mut input = defaults();
        input["tunnel_token"] = json!(token);
        let prepared = prepare(input.clone(), &json!({})).unwrap();
        let exposed = public(prepared.clone(), 4);
        assert_eq!(exposed["tunnel_token_configured"], true);
        assert!(exposed.get("tunnel_token").is_none());
        input.as_object_mut().unwrap().remove("tunnel_token");
        assert_eq!(
            prepare(input.clone(), &prepared).unwrap()["tunnel_token"],
            token
        );
        input["tunnel_token"] = json!("");
        assert!(prepare(input, &prepared).unwrap()["tunnel_token"].is_null());
        assert!(tunnel_id("not-a-connector-token").is_err());
    }
}

#[cfg(test)]
mod integration_tests {
    use super::*;
    use crate::deployments::test_support::{Fixture, call};
    use crate::gateway::GatewayConfig;
    #[tokio::test]
    #[ignore = "requires isolated PostgreSQL fixture"]
    async fn ingress_settings_authorization_revision_encryption_and_restart() {
        let f = Fixture::new().await;
        let unauth = call(
            &f.app,
            "GET",
            "/api/v1/auth/ingress",
            "",
            Value::Null,
            &[],
            false,
        )
        .await;
        assert_eq!(unauth.status, StatusCode::UNAUTHORIZED);
        let reply = f.request("GET", "/api/v1/auth/ingress", Value::Null).await;
        assert_eq!(reply.status, StatusCode::OK);
        let gateway = reply.body["gateway"].clone();
        let mut values = json!({"gateway":gateway,"tunnel_enabled":false});
        values["gateway"]["mode"] = json!("off");
        let token = base64::engine::general_purpose::STANDARD.encode(
            json!({"t":"01234567-89ab-4def-8123-456789abcdef","s":"disposable-connector-secret"})
                .to_string(),
        );
        values["tunnel_token"] = json!(token);
        let payload = json!({"revision":0,"values":values});
        assert_eq!(
            f.request(
                "POST",
                "/api/v1/auth/platform-settings/ingress",
                payload.clone()
            )
            .await
            .status,
            StatusCode::NO_CONTENT
        );
        let stored: Vec<u8> = sqlx::query_scalar(
            "SELECT config_cipher FROM platform_settings WHERE section='ingress'",
        )
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
        assert!(!stored.windows(token.len()).any(|w| w == token.as_bytes()));
        assert_eq!(
            f.request("POST", "/api/v1/auth/platform-settings/ingress", payload)
                .await
                .status,
            StatusCode::CONFLICT
        );
        let exposed = f.request("GET", "/api/v1/auth/ingress", Value::Null).await;
        assert_eq!(exposed.body["revision"], 1);
        assert_eq!(exposed.body["tunnel_token_configured"], true);
        assert!(exposed.body.get("tunnel_token").is_none());
        assert!(!exposed.body.to_string().contains(&token));
        let mut restarted = f.state.clone();
        restarted.gateway = GatewayConfig::default().into();
        initialize(&restarted).await.unwrap();
        assert!(restarted.gateway.domain_target().is_none());
        sqlx::query("UPDATE auth_sessions SET authenticated_at=now()-interval '20 minutes'")
            .execute(&f.state.pool)
            .await
            .unwrap();
        assert_eq!(
            f.request(
                "POST",
                "/api/v1/auth/platform-settings/ingress",
                json!({"revision":1,"values":values})
            )
            .await
            .status,
            StatusCode::UNAUTHORIZED
        );
        // A member's live role is checked, not only the browser's navigation visibility.
        sqlx::query("INSERT INTO auth_users(id,name,email,password_hash,system_role) VALUES($1,'Backup admin','backup-admin@example.com','unused','admin')").bind(uuid::Uuid::new_v4()).execute(&f.state.pool).await.unwrap();
        sqlx::query("UPDATE auth_users SET system_role='user' WHERE id=$1")
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
        assert_eq!(
            f.request("GET", "/api/v1/auth/ingress", Value::Null)
                .await
                .status,
            StatusCode::FORBIDDEN
        );
        f.finish().await;
    }
}
