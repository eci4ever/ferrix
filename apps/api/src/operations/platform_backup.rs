//! Portable encrypted control-plane snapshots. Service volume contents are deliberately excluded.
use crate::{ApiError, AppState, auth::Identity};
use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use rand::RngCore;
use serde_json::{Value, json};
use sqlx::{Connection, Executor};
const LIMIT: usize = 64 * 1024 * 1024;
const MAGIC: &[u8] = b"FERRIXCP1";
fn error() -> ApiError {
    ApiError(
        StatusCode::UNPROCESSABLE_ENTITY,
        "Could not create a bounded platform backup. Check database connectivity and the 64 MiB export limit.",
    )
}
fn encode(key: &[u8; 32], value: &Value) -> Result<Vec<u8>, ApiError> {
    let plain = serde_json::to_vec(value).map_err(|_| error())?;
    if plain.len() > LIMIT {
        return Err(error());
    }
    let mut nonce = [0; 24];
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    let encrypted = XChaCha20Poly1305::new(key.into())
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: &plain,
                aad: MAGIC,
            },
        )
        .map_err(|_| error())?;
    Ok([MAGIC, &nonce, &encrypted].concat())
}
fn decode(key: &[u8; 32], bytes: &[u8]) -> Result<Value, ApiError> {
    if bytes.len() > LIMIT + 128 || bytes.len() < 49 || !bytes.starts_with(MAGIC) {
        return Err(error());
    }
    let plain = XChaCha20Poly1305::new(key.into())
        .decrypt(
            XNonce::from_slice(&bytes[9..33]),
            Payload {
                msg: &bytes[33..],
                aad: MAGIC,
            },
        )
        .map_err(|_| error())?;
    serde_json::from_slice(&plain).map_err(|_| error())
}
fn identifier(name: &str) -> Result<String, ApiError> {
    if name.is_empty()
        || name.len() > 63
        || !name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
    {
        return Err(error());
    }
    Ok(format!("\"{name}\""))
}
pub(super) fn routes() -> Router<AppState> {
    Router::new().route("/api/v1/platform/backup", post(export))
}
async fn export(State(state): State<AppState>, id: Identity) -> Result<Json<Value>, ApiError> {
    id.admin()?;
    id.fresh()?;
    // One MVCC snapshot preserves cross-table relationships while services keep running.
    let mut tx = state.pool.begin().await?;
    tx.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .await?;
    let tables:Vec<String>=sqlx::query_scalar("SELECT tablename::text FROM pg_tables WHERE schemaname=current_schema() AND tablename<>'_sqlx_migrations' ORDER BY tablename").fetch_all(&mut *tx).await?;
    let migrations: Vec<i64> =
        sqlx::query_scalar("SELECT version FROM _sqlx_migrations WHERE success ORDER BY version")
            .fetch_all(&mut *tx)
            .await?;
    let mut records = serde_json::Map::new();
    let mut total = 0usize;
    for table in tables {
        let name = identifier(&table)?;
        let size: Option<i64> = sqlx::query_scalar(&format!(
            "SELECT sum(octet_length(to_jsonb(t)::text))::bigint FROM {name} t"
        ))
        .fetch_one(&mut *tx)
        .await?;
        total = total.saturating_add(size.unwrap_or(0) as usize);
        if total > LIMIT - 1024 * 1024 {
            return Err(error());
        }
        let rows: Value = sqlx::query_scalar(&format!(
            "SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM {name} t"
        ))
        .fetch_one(&mut *tx)
        .await?;
        records.insert(table, rows);
    }
    tx.commit().await?;
    let mut installation = serde_json::Map::new();
    installation.insert("FERRIX_AUTH_ORIGIN".into(), json!(state.auth.origin));
    for name in [
        "FERRIX_AUTO_DOMAIN",
        "FERRIX_PUBLIC_IP",
        "FERRIX_INGRESS_IP",
        "FERRIX_DOMAIN_SUFFIX",
        "FERRIX_WEBSITE_HTTPS",
        "FERRIX_WEBSITE_HTTP_PORT",
        "FERRIX_WEBSITE_HTTPS_PORT",
        "FERRIX_INGRESS_NETWORK",
        "FERRIX_TUNNEL_ORIGIN",
        "TZ",
    ] {
        if let Ok(value) = std::env::var(name) {
            installation.insert(name.into(), json!(value));
        }
    }
    let key = rand::random::<[u8; 32]>();
    let snapshot = json!({"format":1,"version":env!("CARGO_PKG_VERSION"),"created_at":chrono::Utc::now(),"migrations":migrations,"auth_key":hex::encode(state.auth.key),"installation":installation,"tables":records});
    let encrypted = tokio::task::spawn_blocking(move || encode(&key, &snapshot))
        .await
        .map_err(|_| error())??;
    sqlx::query("INSERT INTO auth_audit(id,user_id,organization_id,action,actor_name) VALUES($1,$2,$3,'platform.backup_exported',$4)").bind(uuid::Uuid::new_v4()).bind(id.user_id).bind(id.organization_id).bind(id.name).execute(&state.pool).await?;
    // Hex transport is bounded and easy to download without putting a key in a URL.
    Ok(Json(
        json!({"filename":format!("ferrix-platform-{}.fcp",chrono::Utc::now().format("%Y%m%dT%H%M%SZ")),"recovery_key":hex::encode(key),"archive_hex":hex::encode(encrypted),"message":"Store the recovery key separately. Includes secrets and platform records, not service volumes or Docker images."}),
    ))
}
/// Offline recovery into an empty migrated database only. Called before any workers start.
pub(crate) async fn restore(path: &str) -> Result<(), Box<dyn std::error::Error>> {
    let recovery = std::env::var("FERRIX_RECOVERY_KEY")?;
    let key: [u8; 32] = hex::decode(recovery)?
        .try_into()
        .map_err(|_| "Use the original 64-character recovery key")?;
    if tokio::fs::metadata(path).await?.len() > LIMIT as u64 + 128 {
        return Err("Backup exceeds recovery limit".into());
    }
    let snapshot = decode(&key, &tokio::fs::read(path).await?)
        .map_err(|_| "Invalid backup or recovery key")?;
    if snapshot["format"] != 1 {
        return Err("Unsupported platform backup".into());
    }
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(2)
        .connect(&std::env::var("DATABASE_URL")?)
        .await?;
    sqlx::migrate!("./migrations").run(&pool).await?;
    let mut conn = pool.acquire().await?;
    let mut tx = conn.begin().await?;
    tx.execute("SELECT pg_advisory_xact_lock(hashtextextended(current_database()||':'||current_schema()||':ferrix-platform-restore',0))").await?;
    let count: i64 = sqlx::query_scalar("SELECT (SELECT count(*) FROM auth_users)+(SELECT count(*) FROM auth_organizations)+(SELECT count(*) FROM projects)+(SELECT count(*) FROM applications)+(SELECT count(*) FROM platform_settings)")
        .fetch_one(&mut *tx)
        .await?;
    if count != 0 {
        return Err(
            "Restore requires an empty installation. Stop Ferrix and choose a new empty database."
                .into(),
        );
    }
    let current: Vec<i64> =
        sqlx::query_scalar("SELECT version FROM _sqlx_migrations WHERE success ORDER BY version")
            .fetch_all(&mut *tx)
            .await?;
    if snapshot["migrations"] != json!(current) {
        return Err("Restore with the same Ferrix schema version that created this backup.".into());
    }
    let tables = snapshot["tables"].as_object().ok_or("Invalid table data")?;
    let known:Vec<String>=sqlx::query_scalar("SELECT tablename::text FROM pg_tables WHERE schemaname=current_schema() AND tablename<>'_sqlx_migrations'").fetch_all(&mut *tx).await?;
    if tables.len() != known.len() || known.iter().any(|t| !tables.contains_key(t)) {
        return Err("Backup tables do not match installation schema".into());
    }
    let dependencies:Vec<(String,String)>=sqlx::query_as("SELECT child.relname::text,parent.relname::text FROM pg_constraint c JOIN pg_class child ON child.oid=c.conrelid JOIN pg_namespace n ON n.oid=child.relnamespace JOIN pg_class parent ON parent.oid=c.confrelid WHERE c.contype='f' AND NOT c.condeferrable AND n.nspname=current_schema() AND child.oid<>parent.oid AND NOT (child.relname='applications' AND parent.relname='application_source_uploads')").fetch_all(&mut *tx).await?;
    let mut remaining = known;
    let mut ordered = Vec::new();
    while !remaining.is_empty() {
        let Some(index) = remaining.iter().position(|t| {
            !dependencies
                .iter()
                .any(|(child, parent)| child == t && remaining.contains(parent))
        }) else {
            return Err("Schema has a non-deferrable dependency cycle".into());
        };
        ordered.push(remaining.remove(index));
    }
    // Refuse to recover identities/data mappings while containers belonging to this backup run.
    let apps = tables
        .get("applications")
        .and_then(Value::as_array)
        .ok_or("Missing services")?;
    let docker = bollard::Docker::connect_with_defaults()?;
    for app in apps {
        let app = app["id"].as_str().ok_or("Invalid service id")?;
        uuid::Uuid::parse_str(app)?;
        let rows = docker
            .list_containers(Some(
                bollard::query_parameters::ListContainersOptionsBuilder::default()
                    .filters(&std::collections::HashMap::from([(
                        "label".to_owned(),
                        vec![
                            format!("io.ferrix.application={app}"),
                            "io.ferrix.managed=true".into(),
                        ],
                    )]))
                    .build(),
            ))
            .await?;
        if !rows.is_empty() {
            return Err(
                "Stop existing service containers before recovering this installation".into(),
            );
        }
    }
    tx.execute("SET CONSTRAINTS ALL DEFERRED").await?;
    // Disable only user triggers during an authenticated offline snapshot restore. FK constraints remain enabled.
    for table in &ordered {
        let name = identifier(table).map_err(|_| "Invalid table")?;
        tx.execute(format!("ALTER TABLE {name} DISABLE TRIGGER USER").as_str())
            .await?;
    }
    // Empty installation defaults (for example telemetry policy) must not conflict with the snapshot.
    let names = ordered
        .iter()
        .map(|t| identifier(t))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Invalid table")?;
    tx.execute(format!("TRUNCATE {}", names.join(",")).as_str())
        .await?;
    for table in ordered {
        let name = identifier(&table).map_err(|_| "Invalid table")?;
        let mut rows = tables[&table].clone();
        if table == "applications"
            && let Some(records) = rows.as_array_mut()
        {
            for row in records {
                row["source_upload_id"] = Value::Null;
            }
        }
        if !rows.is_array() {
            return Err("Invalid table rows".into());
        }
        sqlx::query(&format!(
            "INSERT INTO {name} SELECT * FROM jsonb_populate_recordset(NULL::{name},$1)"
        ))
        .bind(rows)
        .execute(&mut *tx)
        .await?;
    }
    // Break the nullable Application ↔ source upload cycle without disabling FK constraints.
    if let Some(apps) = tables.get("applications") {
        sqlx::query("UPDATE applications a SET source_upload_id=(r.value->>'source_upload_id')::uuid FROM jsonb_array_elements($1) AS r(value) WHERE a.id=(r.value->>'id')::uuid").bind(apps).execute(&mut *tx).await?;
    }
    // Recovery never resumes stale sessions, pending deployments, schedules, webhooks or build triggers.
    tx.execute("DELETE FROM platform_settings WHERE section='ingress'; DELETE FROM auth_sessions; DELETE FROM auth_api_keys; DELETE FROM auth_login_challenges; DELETE FROM auth_password_resets; UPDATE terminal_connections SET closed_at=coalesce(closed_at,now()); UPDATE backup_policies SET enabled=false,next_run_at=NULL; UPDATE managed_backup_policies SET enabled=false,next_run_at=NULL; UPDATE notification_webhooks SET enabled=false; UPDATE container_jobs SET enabled=false,next_run_at=NULL; UPDATE container_job_runs SET status='skipped',finished_at=coalesce(finished_at,now()),message='Disabled after platform recovery.' WHERE status IN ('queued','running'); UPDATE service_schedules SET enabled=false,next_start_at=NULL,next_stop_at=NULL; UPDATE notification_deliveries SET status='cancelled' WHERE status IN ('queued','running'); UPDATE service_schedule_runs SET status='skipped' WHERE status IN ('queued','running'); UPDATE application_git_sources SET auto_deploy=false,pending_delivery=NULL,pending_sha=NULL,pending_sender=NULL; UPDATE deployments SET status='failed',restore_container_id=NULL,finished_at=coalesce(finished_at,now()) WHERE status IN ('queued','running'); UPDATE applications SET active_container_id=NULL,active_deployment_id=NULL,host_port=NULL; UPDATE database_jobs SET status='failed' WHERE status IN ('queued','running'); UPDATE project_bundle_jobs SET status='failed' WHERE status IN ('queued','running','resuming','preview','cutover_queued','cutting_over'); DELETE FROM project_maintenance; UPDATE github_preview_policies SET enabled=false; UPDATE github_previews SET status='closed'; UPDATE application_domains SET dns_status='pending',tls_status='pending',verified_at=NULL,http_status='unverified'").await?;
    let auth_key = snapshot["auth_key"]
        .as_str()
        .ok_or("Missing encryption key")?;
    if hex::decode(auth_key)?.len() != 32 {
        return Err("Invalid encryption key".into());
    }
    let output =
        std::env::var("FERRIX_RECOVERY_ENV_FILE").unwrap_or_else(|_| "ferrix-recovery.env".into());
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(output)?;
    writeln!(file, "FERRIX_AUTH_KEY={auth_key}")?;
    writeln!(
        file,
        "# Original host settings (review before applying to a new host): {}",
        snapshot["installation"]
    )?;
    file.sync_all()?;
    // Drain deferred FK checks before ALTER TABLE re-enables user triggers.
    tx.execute("SET CONSTRAINTS ALL IMMEDIATE").await?;
    for table in tables.keys() {
        let name = identifier(table).map_err(|_| "Invalid table")?;
        tx.execute(format!("ALTER TABLE {name} ENABLE TRIGGER USER").as_str())
            .await?;
    }
    sqlx::query("INSERT INTO auth_audit(id,action,actor_name) VALUES($1,'platform.restored','Offline recovery')").bind(uuid::Uuid::new_v4()).execute(&mut *tx).await?;
    tx.commit().await?;
    drop(conn);
    pool.close().await;
    println!(
        "Platform records restored. Copy FERRIX_AUTH_KEY from the private recovery env file into the installation environment, restart Ferrix, then review and redeploy services. Automation and API keys were disabled."
    );
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encrypted_snapshots_reject_tampering_and_wrong_keys() {
        let key = [8; 32];
        let bytes = encode(&key, &json!({"format":1,"tables":{},"auth_key":"secret"})).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("secret"));
        assert_eq!(decode(&key, &bytes).unwrap()["format"], 1);
        assert!(decode(&[9; 32], &bytes).is_err());
        let mut bad = bytes;
        bad[40] ^= 1;
        assert!(decode(&key, &bad).is_err());
        assert!(identifier("a;drop table x").is_err());
    }
}
