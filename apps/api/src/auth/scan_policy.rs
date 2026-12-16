//! Reviewable organization-wide rules. Exception checks are applied separately to individual findings.
use super::*;
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub(crate) enum ScanPolicy {
    Strict,
    Recommended,
    CriticalOnly,
}
impl ScanPolicy {
    fn audit_name(self) -> &'static str {
        match self {
            Self::Strict => "strict",
            Self::Recommended => "recommended",
            Self::CriticalOnly => "critical_only",
        }
    }
    pub(crate) fn blocks_fixed(self, severity: &str) -> bool {
        match severity {
            "CRITICAL" => true,
            "HIGH" => self != Self::CriticalOnly,
            "MEDIUM" => self == Self::Strict,
            _ => false,
        }
    }
    pub(crate) fn threshold(self) -> &'static str {
        match self {
            Self::Strict => "MEDIUM/HIGH/CRITICAL",
            Self::Recommended => "HIGH/CRITICAL",
            Self::CriticalOnly => "CRITICAL",
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    scan_policy: ScanPolicy,
}

pub(super) async fn update(
    State(state): State<AppState>,
    id: Identity,
    Json(input): Json<Change>,
) -> Result<StatusCode, ApiError> {
    save(&state, &id, id.organization_id, input.scan_policy, false).await
}

pub(super) async fn platform_update(
    State(state): State<AppState>,
    id: Identity,
    Path(org): Path<Uuid>,
    Json(input): Json<Change>,
) -> Result<StatusCode, ApiError> {
    save(&state, &id, org, input.scan_policy, true).await
}

async fn save(
    state: &AppState,
    id: &Identity,
    org: Uuid,
    next: ScanPolicy,
    platform: bool,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    management::authorize(&mut tx, id, if platform { "platform" } else { "manager" }).await?;
    let previous: ScanPolicy =
        sqlx::query_scalar("SELECT scan_policy FROM auth_organizations WHERE id=$1 FOR UPDATE")
            .bind(org)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(ApiError(StatusCode::NOT_FOUND, "Organization not found."))?;
    if previous != next {
        sqlx::query("UPDATE auth_organizations SET scan_policy=$1 WHERE id=$2")
            .bind(next)
            .bind(org)
            .execute(&mut *tx)
            .await?;
        let scope = if platform { "platform" } else { "organization" };
        let action = format!(
            "{scope}.scan_policy_changed.{}_to_{}",
            previous.audit_name(),
            next.audit_name()
        );
        log_target(&mut tx, id.user_id, org, &action, org).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Schedule {
    rescan_days: i16,
}

pub(super) async fn schedule(
    State(state): State<AppState>,
    id: Identity,
    Json(input): Json<Schedule>,
) -> Result<StatusCode, ApiError> {
    let mut tx = state.pool.begin().await?;
    management::authorize(&mut tx, &id, "manager").await?;
    let days = input.rescan_days;
    if !matches!(days, 0 | 1 | 7) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Choose off, daily or weekly.",
        ));
    }
    let org = id.organization_id;
    let changed = sqlx::query(
        "UPDATE auth_organizations SET rescan_days=$2,
         rescan_next_at=CASE WHEN $2::smallint>0 THEN now() END
         WHERE id=$1 AND rescan_days<>$2",
    )
    .bind(org)
    .bind(days)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if changed > 0 {
        if days == 0 {
            sqlx::query(
                "DELETE FROM image_rescans WHERE organization_id=$1 AND scan_status='queued'",
            )
            .bind(org)
            .execute(&mut *tx)
            .await?;
        }
        log_target(
            &mut tx,
            id.user_id,
            org,
            &format!("organization.scan_schedule_changed.{days}d"),
            org,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::deployments::test_support::Fixture;
    use serde_json::{Value, json};

    #[tokio::test]
    #[ignore = "requires FERRIX_TEST_DATABASE_URL"]
    async fn policy_is_scoped_authorized_and_audited() {
        let f = Fixture::new().await;
        let path = "/api/v1/auth/organizations/scan-policy";
        let read = "/api/v1/auth/organizations/policy";
        let strict = json!({"scan_policy":"strict"});
        let critical = json!({"scan_policy":"critical_only"});
        assert_eq!(
            f.request("GET", read, Value::Null).await.body["scan_policy"],
            "recommended"
        );
        let other = Uuid::new_v4();
        sqlx::query("INSERT INTO auth_organizations(id,name) VALUES($1,'Other')")
            .bind(other)
            .execute(&f.state.pool)
            .await
            .unwrap();
        let platform = format!("/api/v1/auth/admin/organizations/{other}/scan-policy");
        assert_eq!(
            f.request("POST", &platform, critical.clone()).await.status,
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            f.request("GET", read, Value::Null).await.body["scan_policy"],
            "recommended"
        );
        assert_eq!(
            f.request(
                "GET",
                &platform.replace("scan-policy", "policy"),
                Value::Null
            )
            .await
            .body["scan_policy"],
            "critical_only"
        );
        sqlx::query("UPDATE auth_users SET system_role='user' WHERE id=$1")
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
        assert_eq!(
            f.request("POST", &platform, strict.clone()).await.status,
            StatusCode::FORBIDDEN
        );
        for invalid in [
            json!({"scan_policy":"off"}),
            json!({"scan_policy":"strict","organization_id":other}),
        ] {
            assert_eq!(
                f.request("POST", path, invalid).await.status,
                StatusCode::UNPROCESSABLE_ENTITY
            );
        }
        for _ in 0..2 {
            assert_eq!(
                f.request("POST", path, strict.clone()).await.status,
                StatusCode::NO_CONTENT
            );
        }
        for role in ["admin", "member"] {
            sqlx::query("UPDATE auth_members SET role=$1 WHERE user_id=$2 AND organization_id=$3")
                .bind(role)
                .bind(f.user)
                .bind(f.org)
                .execute(&f.state.pool)
                .await
                .unwrap();
            if role == "admin" {
                assert_eq!(
                    f.request("POST", path, critical.clone()).await.status,
                    StatusCode::NO_CONTENT
                );
            } else {
                assert_eq!(
                    f.request("POST", path, strict.clone()).await.status,
                    StatusCode::FORBIDDEN
                );
                assert_eq!(
                    f.request("GET", read, Value::Null).await.status,
                    StatusCode::FORBIDDEN
                );
            }
        }
        sqlx::query("UPDATE auth_members SET role='owner' WHERE user_id=$1")
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
        sqlx::query("UPDATE auth_sessions SET authenticated_at=now()-interval '16 minutes' WHERE user_id=$1").bind(f.user).execute(&f.state.pool).await.unwrap();
        assert_eq!(
            f.request("POST", path, strict).await.status,
            StatusCode::UNAUTHORIZED
        );
        let records:Vec<(Uuid,String)>=sqlx::query_as("SELECT organization_ref,action FROM auth_audit WHERE actor_id=$1 AND target_id=organization_ref AND action LIKE '%scan_policy_changed%' ORDER BY created_at")
            .bind(f.user).fetch_all(&f.state.pool).await.unwrap();
        assert_eq!(
            records,
            vec![
                (
                    other,
                    "platform.scan_policy_changed.recommended_to_critical_only".into()
                ),
                (
                    f.org,
                    "organization.scan_policy_changed.recommended_to_strict".into()
                ),
                (
                    f.org,
                    "organization.scan_policy_changed.strict_to_critical_only".into()
                )
            ]
        );
        f.finish().await;
    }
}
