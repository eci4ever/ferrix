use crate::{ApiError, AppState, auth::Identity};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};
use uuid::Uuid;
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    url: String,
    format: String,
    signing_secret: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    enabled: bool,
    url: Option<String>,
    format: String,
    revision: Option<Uuid>,
}
fn invalid() -> ApiError {
    ApiError(
        StatusCode::UNPROCESSABLE_ENTITY,
        "Use a public HTTPS webhook URL and format generic, slack or discord.",
    )
}
fn url(input: &str) -> Result<url::Url, ApiError> {
    let url = url::Url::parse(input).map_err(|_| invalid())?;
    if input.len() > 2048
        || url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.port_or_known_default() != Some(443)
    {
        return Err(invalid());
    }
    Ok(url)
}
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_multicast()
                || v.is_broadcast()
                || v.is_unspecified()
                || o[0] == 0
                || o[0] >= 224
                || (o[0] == 100 && (64..=127).contains(&o[1]))
                || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
                || v.is_documentation())
        }
        IpAddr::V6(v) => {
            v.segments()[0] & 0xe000 == 0x2000
                && !v.is_multicast()
                && !v.is_unspecified()
                && !(v.segments()[0] == 0x2001 && v.segments()[1] == 0x0db8)
        }
    }
}
async fn client(url: &url::Url) -> Result<reqwest::Client, ApiError> {
    let host = url.host_str().ok_or_else(invalid)?;
    let addresses: Vec<SocketAddr> =
        tokio::time::timeout(Duration::from_secs(5), tokio::net::lookup_host((host, 443)))
            .await
            .map_err(|_| invalid())?
            .map_err(|_| invalid())?
            .collect();
    if addresses.is_empty() || addresses.len() > 32 || addresses.iter().any(|ip| !public(ip.ip())) {
        return Err(invalid());
    }
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .resolve_to_addrs(host, &addresses)
        .build()
        .map_err(|_| invalid())
}
fn purpose(org: Uuid) -> String {
    format!("ferrix:notification-webhook:{org}")
}
fn seal(state: &AppState, org: Uuid, value: &Config) -> Result<Vec<u8>, ApiError> {
    super::crypt(
        state,
        &purpose(org),
        &serde_json::to_vec(value).map_err(|_| invalid())?,
        true,
    )
}
fn open(state: &AppState, org: Uuid, cipher: &[u8]) -> Result<Config, ApiError> {
    serde_json::from_slice(&super::crypt(state, &purpose(org), cipher, false)?)
        .map_err(|_| invalid())
}
pub(super) fn routes() -> Router<AppState> {
    Router::new().route("/api/v1/notifications/webhook", get(read).post(save))
}
async fn read(State(state): State<AppState>, id: Identity) -> Result<Json<Value>, ApiError> {
    id.manager()?;
    let row: Option<(bool, Vec<u8>, Uuid)> = sqlx::query_as(
        "SELECT enabled,config_cipher,revision FROM notification_webhooks WHERE organization_id=$1",
    )
    .bind(id.organization_id)
    .fetch_optional(&state.pool)
    .await?;
    let config = match row {
        Some((enabled, cipher, revision)) => {
            let value = open(&state, id.organization_id, &cipher)?;
            let endpoint = url(&value.url)?;
            json!({"enabled":enabled,"configured":true,"host":endpoint.host_str(),"format":value.format,"revision":revision})
        }
        None => json!({"enabled":false,"configured":false,"format":"generic","revision":null}),
    };
    let deliveries:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'notification_id',notification_id,'status',status,'attempts',attempts,'message',message,'finished_at',finished_at) FROM notification_deliveries WHERE organization_id=$1 ORDER BY next_attempt_at DESC LIMIT 30").bind(id.organization_id).fetch_all(&state.pool).await?;
    Ok(Json(json!({"config":config,"deliveries":deliveries})))
}
async fn save(
    State(state): State<AppState>,
    id: Identity,
    Json(input): Json<Edit>,
) -> Result<Json<Value>, ApiError> {
    id.manager()?;
    id.fresh()?;
    if !matches!(input.format.as_str(), "generic" | "slack" | "discord") {
        return Err(invalid());
    }
    if let Some(endpoint) = input.url.as_ref().filter(|u| !u.is_empty()) {
        client(&url(endpoint)?).await?;
    }
    let mut tx = state.pool.begin().await?;
    // Serialize first-save races as well as edits.
    sqlx::query("SELECT id FROM auth_organizations WHERE id=$1 FOR UPDATE")
        .bind(id.organization_id)
        .execute(&mut *tx)
        .await?;
    let old:Option<(Vec<u8>,Uuid)>=sqlx::query_as("SELECT config_cipher,revision FROM notification_webhooks WHERE organization_id=$1 FOR UPDATE").bind(id.organization_id).fetch_optional(&mut *tx).await?;
    if old.as_ref().map(|v| v.1) != input.revision {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Webhook settings changed. Reload before saving.",
        ));
    }
    let mut config = if let Some((cipher, _)) = old {
        open(&state, id.organization_id, &cipher)?
    } else {
        Config {
            url: String::new(),
            format: input.format.clone(),
            signing_secret: hex::encode(rand::random::<[u8; 32]>()),
        }
    };
    if let Some(endpoint) = input.url.filter(|u| !u.is_empty()) {
        url(&endpoint)?;
        config.url = endpoint;
    }
    config.format = input.format;
    if config.url.is_empty() {
        return Err(invalid());
    }
    let revision = Uuid::new_v4();
    sqlx::query("INSERT INTO notification_webhooks(organization_id,enabled,configured_by,config_cipher,revision) VALUES($1,$2,$3,$4,$5) ON CONFLICT(organization_id) DO UPDATE SET enabled=EXCLUDED.enabled,configured_by=EXCLUDED.configured_by,config_cipher=EXCLUDED.config_cipher,revision=EXCLUDED.revision,updated_at=now()")
 .bind(id.organization_id).bind(input.enabled).bind(id.user_id).bind(seal(&state,id.organization_id,&config)?).bind(revision).execute(&mut *tx).await?;
    sqlx::query("UPDATE notification_deliveries SET status='cancelled',message='Webhook settings changed.',finished_at=now() WHERE organization_id=$1 AND status IN ('queued','running')").bind(id.organization_id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"revision":revision,"signing_secret":config.signing_secret,"message":"Webhook settings saved. No test message was sent."}),
    ))
}
fn body(format: &str, payload: &Value) -> Value {
    let text = format!(
        "{}\n{}",
        payload["title"].as_str().unwrap_or("Ferrix notification"),
        payload["message"].as_str().unwrap_or("")
    );
    match format {
        "slack" => {
            json!({"text":text.replace('&',"&amp;").replace('<',"&lt;").replace('>',"&gt;"),"mrkdwn":false,"parse":"none","link_names":false})
        }
        "discord" => json!({"content":text,"allowed_mentions":{"parse":[]}}),
        _ => payload.clone(),
    }
}
async fn transmit(config: Config, payload: Value, job: Uuid) -> Result<bool, ApiError> {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    let endpoint = url(&config.url)?;
    let client = client(&endpoint).await?;
    let bytes = serde_json::to_vec(&body(&config.format, &payload)).map_err(|_| invalid())?;
    let timestamp = chrono::Utc::now().timestamp().to_string();
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(config.signing_secret.as_bytes())
        .map_err(|_| invalid())?;
    mac.update(timestamp.as_bytes());
    mac.update(b".");
    mac.update(&bytes);
    let response = client
        .post(endpoint)
        .header("Content-Type", "application/json")
        .header("X-Ferrix-Delivery", job.to_string())
        .header("X-Ferrix-Timestamp", timestamp)
        .header(
            "X-Ferrix-Signature",
            format!("sha256={}", hex::encode(mac.finalize().into_bytes())),
        )
        .body(bytes)
        .send()
        .await
        .map_err(|_| invalid())?;
    Ok(response.status().is_success())
}
pub(super) async fn deliver(state: &AppState) -> Result<(), ApiError> {
    deliver_using(state, transmit).await
}
// The production transport always performs public-address checks and HTTPS. Tests inject only a transport, never authorization or queue outcomes.
async fn deliver_using<F>(
    state: &AppState,
    sender: impl Fn(Config, Value, Uuid) -> F + Send + Sync,
) -> Result<(), ApiError>
where
    F: std::future::Future<Output = Result<bool, ApiError>> + Send,
{
    let mut conn = state.pool.acquire().await?;
    let lock:bool=sqlx::query_scalar("SELECT pg_try_advisory_lock(hashtextextended(current_database()||':'||current_schema()||':ferrix-notification-delivery',0))").fetch_one(&mut *conn).await?;
    if !lock {
        return Ok(());
    }
    let result=async {
 let jobs:Vec<(Uuid,Uuid,Uuid,Uuid,i32)>=sqlx::query_as("SELECT id,organization_id,notification_id,revision,attempts FROM notification_deliveries WHERE status IN ('queued','running') AND next_attempt_at<=now() ORDER BY next_attempt_at LIMIT 10").fetch_all(&mut *conn).await?;
 for (job,org,event,revision,attempts) in jobs {
  let config:Option<Vec<u8>>=sqlx::query_scalar("SELECT w.config_cipher FROM notification_webhooks w JOIN auth_users u ON u.id=w.configured_by JOIN auth_members m ON m.user_id=u.id AND m.organization_id=w.organization_id WHERE w.organization_id=$1 AND w.enabled AND w.revision=$2 AND m.role IN ('owner','admin') AND NOT auth_user_banned(u.banned,u.ban_expires_at)").bind(org).bind(revision).fetch_optional(&mut *conn).await?;
  let Some(cipher)=config else {sqlx::query("UPDATE notification_deliveries SET status='cancelled',message='Webhook disabled, changed, or permission revoked.',finished_at=now() WHERE id=$1").bind(job).execute(&mut *conn).await?;continue};
  let payload:Option<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'organization_id',organization_id,'project_id',project_id,'service_id',service_id,'kind',kind,'title',title,'message',message,'occurred_at',created_at) FROM notifications WHERE id=$1 AND organization_id=$2 AND expires_at>now()").bind(event).bind(org).fetch_optional(&mut *conn).await?;
  let Some(payload)=payload else {sqlx::query("UPDATE notification_deliveries SET status='cancelled',message='Notification expired.',finished_at=now() WHERE id=$1").bind(job).execute(&mut *conn).await?;continue};
  sqlx::query("UPDATE notification_deliveries SET status='running',attempts=attempts+1,next_attempt_at=now()+interval '2 minutes' WHERE id=$1").bind(job).execute(&mut *conn).await?;
  let send=match open(state,org,&cipher){Ok(config)=>sender(config,payload,job).await,Err(error)=>Err(error)};
  let success=matches!(send,Ok(true));let status=if success{"succeeded"}else if attempts>=4{"failed"}else{"queued"};
  sqlx::query("UPDATE notification_deliveries SET status=$2,message=$3,next_attempt_at=now()+make_interval(secs=>$4),finished_at=CASE WHEN $2='queued' THEN NULL ELSE now() END WHERE id=$1 AND revision=$5 AND status='running'").bind(job).bind(status).bind(if success{"Endpoint accepted notification."}else{"Delivery failed. Check endpoint availability and settings."}).bind((30*2i32.pow(attempts.min(4) as u32)) as f64).bind(revision).execute(&mut *conn).await?;
 }
 sqlx::query("DELETE FROM notification_deliveries WHERE finished_at<now()-interval '30 days'").execute(&mut *conn).await?;
 Ok::<(),ApiError>(())
 }.await;
    if sqlx::query("SELECT pg_advisory_unlock(hashtextextended(current_database()||':'||current_schema()||':ferrix-notification-delivery',0))").execute(&mut *conn).await.is_err(){let _=conn.close().await;}
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_metadata_private_redirects_and_mentions() {
        for ip in [
            "127.0.0.1",
            "169.254.169.254",
            "10.1.2.3",
            "::1",
            "::ffff:127.0.0.1",
            "100.64.0.1",
        ] {
            assert!(!public(ip.parse().unwrap()))
        }
        assert!(public("1.1.1.1".parse().unwrap()));
        assert!(url("http://example.com").is_err());
        assert!(url("https://user:secret@example.com").is_err());
        assert_eq!(
            body("discord", &json!({"title":"@everyone","message":"test"}))["allowed_mentions"]["parse"],
            json!([])
        );
    }
}

#[cfg(test)]
mod integration {
    use super::*;
    use crate::deployments::test_support::*;
    use futures_util::FutureExt;
    use std::panic::AssertUnwindSafe;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    #[tokio::test]
    #[ignore = "requires own PostgreSQL; injected transport never sends external messages"]
    async fn encrypted_webhooks_retry_and_cancel_on_revocation() {
        let f = Fixture::new().await;
        let result=AssertUnwindSafe(async{
   let edit=json!({"enabled":true,"url":"https://1.1.1.1/ferrix-test-no-delivery","format":"generic","revision":null});
   let reply=f.request("POST","/api/v1/notifications/webhook",edit).await;assert_eq!(reply.status,StatusCode::OK,"{}",reply.body);
   let revision=reply.body["revision"].as_str().unwrap();let saved=f.request("GET","/api/v1/notifications/webhook",Value::Null).await.body;assert_eq!(saved["config"]["host"],"1.1.1.1");assert!(saved.to_string().find("signing_secret").is_none());assert!(saved.to_string().find("no-delivery").is_none());
   let event=Uuid::new_v4();sqlx::query("INSERT INTO notifications(id,organization_id,project_id,service_id,kind,title,message) SELECT $1,$2,e.project_id,a.id,'deploy_failed','Test deployment','Safe label only' FROM applications a JOIN environments e ON e.id=a.environment_id WHERE a.id=$3").bind(event).bind(f.org).bind(f.service).execute(&f.state.pool).await.unwrap();
   let count=Arc::new(AtomicUsize::new(0));let calls=count.clone();let sender=move|_config:Config,payload:Value,_job:Uuid|{let call=calls.fetch_add(1,Ordering::SeqCst);assert_eq!(payload["title"],"Test deployment");async move{Ok(call>0)}};
   deliver_using(&f.state,&sender).await.unwrap();
   let (status,attempts):(String,i32)=sqlx::query_as("SELECT status,attempts FROM notification_deliveries WHERE notification_id=$1").bind(event).fetch_one(&f.state.pool).await.unwrap();assert_eq!(status,"queued");assert_eq!(attempts,1);
   sqlx::query("UPDATE notification_deliveries SET next_attempt_at=now() WHERE notification_id=$1").bind(event).execute(&f.state.pool).await.unwrap();deliver_using(&f.state,&sender).await.unwrap();
   let (status,attempts):(String,i32)=sqlx::query_as("SELECT status,attempts FROM notification_deliveries WHERE notification_id=$1").bind(event).fetch_one(&f.state.pool).await.unwrap();assert_eq!(status,"succeeded");assert_eq!(attempts,2);
   let event2=Uuid::new_v4();sqlx::query("INSERT INTO notifications(id,organization_id,project_id,service_id,kind,title,message) SELECT $1,$2,e.project_id,a.id,'deploy_failed','Test deployment','Safe label only' FROM applications a JOIN environments e ON e.id=a.environment_id WHERE a.id=$3").bind(event2).bind(f.org).bind(f.service).execute(&f.state.pool).await.unwrap();
   sqlx::query("UPDATE auth_members SET role='member' WHERE organization_id=$1 AND user_id=$2").bind(f.org).bind(f.user).execute(&f.state.pool).await.unwrap();deliver_using(&f.state,&sender).await.unwrap();
   let status:String=sqlx::query_scalar("SELECT status FROM notification_deliveries WHERE notification_id=$1").bind(event2).fetch_one(&f.state.pool).await.unwrap();assert_eq!(status,"cancelled");assert_eq!(count.load(Ordering::SeqCst),2);
   assert_eq!(f.request("POST","/api/v1/notifications/webhook",json!({"enabled":false,"url":null,"format":"generic","revision":revision})).await.status,StatusCode::FORBIDDEN);
  }).catch_unwind().await;
        f.finish().await;
        if let Err(error) = result {
            std::panic::resume_unwind(error)
        }
    }
}
