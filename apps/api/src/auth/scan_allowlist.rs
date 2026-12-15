use super::*;
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(serde::Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Change {
    Add {
        image_id: String,
        cve: String,
        reason: String,
        expires_at: DateTime<Utc>,
    },
    Revoke {
        id: Uuid,
    },
}

pub(super) async fn list(
    State(state): State<AppState>,
    id: Identity,
) -> Result<Json<Value>, ApiError> {
    id.manager()?;
    read(&state, id.organization_id).await
}
pub(super) async fn platform_list(
    State(state): State<AppState>,
    id: Identity,
    Path(org): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    id.admin()?;
    read(&state, org).await
}
async fn read(state: &AppState, org: Uuid) -> Result<Json<Value>, ApiError> {
    let rows:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',id,'image_id',image_id,'cve',cve,'expires_at',expires_at,'reason',reason) FROM scan_allowlist WHERE organization_id=$1 AND expires_at>now() ORDER BY expires_at,id")
        .bind(org).fetch_all(&state.pool).await?;
    Ok(Json(json!({"items":rows})))
}
pub(super) async fn change(
    State(state): State<AppState>,
    id: Identity,
    Json(change): Json<Change>,
) -> Result<StatusCode, ApiError> {
    save(&state, &id, id.organization_id, false, change).await
}
pub(super) async fn platform_change(
    State(state): State<AppState>,
    id: Identity,
    Path(org): Path<Uuid>,
    Json(change): Json<Change>,
) -> Result<StatusCode, ApiError> {
    save(&state, &id, org, true, change).await
}

async fn save(
    state: &AppState,
    id: &Identity,
    org: Uuid,
    platform: bool,
    input: Change,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    management::authorize(&mut tx, id, if platform { "platform" } else { "manager" }).await?;
    let (entry, action, details) = match input {
        Change::Add {
            image_id,
            cve,
            reason,
            expires_at,
        } => {
            let image = image_id.trim();
            let cve = cve.trim().to_ascii_uppercase();
            let reason = reason.trim();
            if reason.is_empty() || reason.chars().count() > 500 || expires_at <= Utc::now() {
                return Err(bad(
                    "Provide a reason of up to 500 characters and a future expiry.",
                ));
            }
            let valid:bool=sqlx::query_scalar("SELECT $1::text ~ '^sha256:[a-f0-9]{64}$' AND $2::text ~ '^CVE-[0-9]{4}-[0-9]{4,19}$'")
                .bind(image).bind(&cve).fetch_one(&mut *tx).await?;
            if !valid {
                return Err(bad("Enter a full sha256 image ID and a CVE ID."));
            }
            sqlx::query(
                "DELETE FROM scan_allowlist WHERE organization_id=$1 AND expires_at<=now()",
            )
            .bind(org)
            .execute(&mut *tx)
            .await?;
            let entry = Uuid::new_v4();
            let added=sqlx::query("INSERT INTO scan_allowlist(id,organization_id,image_id,cve,reason,created_by,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING")
                .bind(entry).bind(org).bind(image).bind(&cve).bind(reason).bind(id.user_id).bind(expires_at).execute(&mut *tx).await?;
            if added.rows_affected() == 0 {
                return Err(bad(
                    "This image already has an active exception for that CVE.",
                ));
            }
            (
                entry,
                "scan_exception_added",
                json!({"image_id":image,"cve":cve,"reason":reason,"expires_at":expires_at}),
            )
        }
        Change::Revoke { id: entry } => {
            let details:Value=sqlx::query_scalar("DELETE FROM scan_allowlist WHERE organization_id=$1 AND id=$2 RETURNING jsonb_build_object('image_id',image_id,'cve',cve,'reason',reason,'expires_at',expires_at)")
                .bind(org).bind(entry).fetch_optional(&mut *tx).await?.ok_or(bad("Exception no longer available."))?;
            (entry, "scan_exception_revoked", details)
        }
    };
    let scope = if platform { "platform" } else { "organization" };
    sqlx::query("INSERT INTO auth_audit(id,user_id,organization_id,action,target_id,scan_exception) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5)")
        .bind(id.user_id).bind(org).bind(format!("{scope}.{action}")).bind(entry).bind(details).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
