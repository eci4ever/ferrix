//! A single approved retry pins the failed deployment's image and configuration.
//! No registry pull, build or subsequent rollback inherits this approval.
use super::*;
use crate::auth;
use sqlx::PgConnection;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Approval {
    reason: String,
    image_id: String,
    acknowledge: bool,
    credentials: auth::accounts::Reauthentication,
}

fn eligible(report: &Value, summary: &Value) -> bool {
    let Some(rows) = report.as_array() else {
        return false;
    };
    // Require the complete report so unreviewed findings are never approved.
    rows.len() == summary["total"].as_u64().unwrap_or(u64::MAX) as usize
        && rows.iter().any(|row| row["blocking"] == true)
        && rows.iter().all(|row| {
            row["blocking"] != true
                || (row["incomplete"] != true
                    && matches!(row["severity"].as_str(), Some("HIGH" | "MEDIUM")))
        })
}

pub(super) async fn available(
    conn: &mut PgConnection,
    service: Uuid,
    source: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM deployments d WHERE id=$1 AND application_id=$2
      AND status='failed' AND scan_status='blocked' AND image_id=scan_summary->>'image_id'
      AND NOT start_stopped AND scan_override_of IS NULL
      AND NOT EXISTS(SELECT 1 FROM deployments n WHERE n.application_id=d.application_id AND (n.created_at>d.created_at OR n.scan_override_of=d.id)))")
        .bind(source).bind(service).fetch_one(conn).await
}

pub(super) fn eligible_report(value: &Value) -> bool {
    eligible(&value["findings"], &value["summary"])
}

pub(super) async fn queue(
    State(state): State<AppState>,
    mut id: Identity,
    Path((service, source)): Path<(Uuid, Uuid)>,
    key: Option<axum::Extension<auth::api_keys::KeyAccess>>,
    Json(input): Json<Approval>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    id.manager()?;
    if key.is_some() {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Use an interactive session.",
        ));
    }
    app_access(&state, &id, service).await?;
    let reason = input.reason.trim();
    if !input.acknowledge || reason.is_empty() || reason.chars().count() > 500 {
        return Err(invalid(
            "Acknowledge the risk and provide a reason of up to 500 characters.",
        ));
    }
    auth::accounts::reauthenticate(State(state.clone()), id.clone(), Json(input.credentials))
        .await?;
    id.authenticated_at = Utc::now();
    let mut tx = state.pool.begin().await?;
    auth::authorize_scan_override(&mut tx, &id).await?;
    let reserved = quotas::reserve(&state, &mut tx).await?;
    sqlx::query_scalar::<_,Uuid>("SELECT a.id FROM applications a JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id WHERE a.id=$1 AND p.organization_id=$2 FOR UPDATE OF a")
        .bind(service).bind(id.organization_id).fetch_optional(&mut *tx).await?.ok_or_else(missing)?;
    backups::ensure_idle(&mut tx, service).await?;
    backups::ensure_restored(&mut tx, service).await?;
    php_templates::ensure_ready(&mut tx, service).await?;
    if !available(&mut tx, service, source).await? {
        return Err(invalid(
            "Only the latest blocked deployment can be retried once. Refresh deployment history.",
        ));
    }
    let (report,summary):(Value,Value)=sqlx::query_as("SELECT scan_report,scan_summary FROM deployments WHERE id=$1 AND application_id=$2 AND image_id=$3 FOR UPDATE")
        .bind(source).bind(service).bind(&input.image_id).fetch_optional(&mut *tx).await?.ok_or_else(missing)?;
    if !eligible(&report, &summary) {
        return Err(invalid(
            "Only complete reports with fixable MEDIUM or HIGH blockers are eligible.",
        ));
    }
    let next = Uuid::new_v4();
    sqlx::query("INSERT INTO deployments(id,application_id,requested_by,requested_by_name,image,container_port,env_cipher,
        service_kind,worker_mode,service_cipher,pinned_image_id,resolved_env_cipher,shared_project_revision,shared_environment_revision,
        source_repository,source_branch,git_commit,source_archive_sha256,source_revision,scan_override_of)
        SELECT $1,application_id,$2,$3,image,container_port,env_cipher,service_kind,worker_mode,service_cipher,image_id,
        resolved_env_cipher,shared_project_revision,shared_environment_revision,source_repository,source_branch,git_commit,
        source_archive_sha256,source_revision,id FROM deployments WHERE id=$4")
        .bind(next).bind(id.user_id).bind(&id.name).bind(source).execute(&mut *tx).await.map_err(database_error)?;
    quotas::check(&state, &mut tx, reserved).await?;
    sqlx::query("INSERT INTO auth_audit(id,user_id,organization_id,action,target_id,deployment_id,scan_exception)
        VALUES(gen_random_uuid(),$1,$2,'deployment.scan_override_approved',$3,$4,$5)")
        .bind(id.user_id).bind(id.organization_id).bind(service).bind(next)
        .bind(json!({"reason":reason,"image_id":input.image_id,"source":source})).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({"id":next,"status":"queued"})),
    ))
}

#[derive(Default)]
pub(super) struct Exceptions {
    allowed: HashSet<String>,
    approved: Vec<Value>,
    source: Option<Uuid>,
}
impl Exceptions {
    pub(super) fn source(&self) -> Option<Uuid> {
        self.source
    }
    pub(super) fn exception(&self, row: &Value) -> Option<&'static str> {
        if row["incomplete"] == true || !matches!(row["severity"].as_str(), Some("MEDIUM" | "HIGH"))
        {
            return None;
        }
        if row["id"]
            .as_str()
            .is_some_and(|cve| self.allowed.contains(cve))
        {
            return Some("allowlist");
        }
        self.approved
            .iter()
            .any(|old| {
                old["blocking"] == true
                    && ["severity", "id", "package", "installed", "fixed"]
                        .iter()
                        .all(|field| old[*field] == row[*field])
            })
            .then_some("override")
    }
}

pub(super) async fn resolve(
    conn: &mut PgConnection,
    job: &worker::Job,
    image: &str,
) -> Result<Exceptions, String> {
    let error = "Could not verify scan exceptions.";
    let allowed:Vec<String>=sqlx::query_scalar("SELECT cve FROM scan_allowlist WHERE organization_id=$1 AND image_id=$2 AND expires_at>clock_timestamp()")
        .bind(job.organization_id).bind(image).fetch_all(&mut *conn).await.map_err(|_|error)?;
    let mut exceptions = Exceptions {
        allowed: allowed.into_iter().collect(),
        ..Default::default()
    };
    let source: Option<Uuid> =
        sqlx::query_scalar("SELECT scan_override_of FROM deployments WHERE id=$1")
            .bind(job.id)
            .fetch_one(&mut *conn)
            .await
            .map_err(|_| error)?;
    if let Some(source) = source {
        let report:Value=sqlx::query_scalar("SELECT s.scan_report FROM deployments d JOIN deployments s ON s.id=d.scan_override_of
            JOIN auth_members m ON m.user_id=d.requested_by AND m.organization_id=$2
            JOIN auth_users u ON u.id=m.user_id
            WHERE d.id=$1 AND s.application_id=d.application_id AND d.pinned_image_id=$3 AND s.image_id=$3
            AND s.scan_status='blocked' AND d.created_at>clock_timestamp()-interval '15 minutes'
            AND m.role IN ('owner','admin') AND NOT auth_user_banned(u.banned,u.ban_expires_at)")
            .bind(job.id).bind(job.organization_id).bind(image).fetch_optional(conn).await.map_err(|_|error)?
            .ok_or("Scan approval expired, changed image or lost authorization. Deploy again.")?;
        exceptions.source = Some(source);
        exceptions.approved = serde_json::from_value(report).map_err(|_| error)?;
    }
    Ok(exceptions)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deployments::test_support::Fixture;

    #[test]
    fn scan_exceptions_never_excuse_critical_or_unreviewed_findings() {
        let row = json!({"id":"CVE-2026-1234","package":"lib","severity":"HIGH","installed":"1","fixed":"2","blocking":true});
        let summary = json!({"total":1});
        assert!(eligible(&json!([row]), &summary));
        assert!(!eligible(&json!([row]), &json!({"total":2})));
        let mut critical = row.clone();
        critical["severity"] = json!("CRITICAL");
        assert!(!eligible(&json!([critical]), &summary));
        let mut grants = Exceptions {
            approved: vec![row.clone()],
            ..Default::default()
        };
        assert_eq!(grants.exception(&row), Some("override"));
        let mut other = row.clone();
        other["package"] = json!("other");
        assert_eq!(grants.exception(&other), None);
        let mut incomplete = row.clone();
        incomplete["incomplete"] = json!(true);
        assert!(!eligible(&json!([incomplete]), &summary));
        assert_eq!(grants.exception(&incomplete), None);
        grants.allowed.insert("CVE-2026-1234".into());
        assert_eq!(grants.exception(&row), Some("allowlist"));
        assert_eq!(grants.exception(&critical), None);
    }

    #[tokio::test]
    #[ignore = "requires FERRIX_TEST_DATABASE_URL"]
    async fn scan_exceptions_are_scoped_audited_and_consumed_once() {
        let f = Fixture::new().await;
        let image = format!("sha256:{}", "a".repeat(64));
        let path = "/api/v1/auth/organizations/scan-allowlist";
        let cve = "CVE-2026-1234";
        let grant = json!({"action":"add","image_id":image,"cve":cve,"reason":"Reviewed upstream","expires_at":Utc::now()+chrono::Duration::hours(2)});
        for (field, bad) in [
            ("expires_at", json!(Utc::now() - chrono::Duration::hours(1))),
            ("reason", json!("  ")),
            ("image_id", json!("latest")),
            ("cve", json!("*")),
        ] {
            let mut input = grant.clone();
            input[field] = bad;
            assert_eq!(
                f.request("POST", path, input).await.status,
                StatusCode::UNPROCESSABLE_ENTITY
            );
        }
        let source = Uuid::new_v4();
        let row = json!({"id":cve,"package":"lib","severity":"HIGH","installed":"1","fixed":"2","blocking":true});
        sqlx::query("INSERT INTO deployments(id,application_id,image,container_port,image_id,status,scan_status,scan_report,scan_summary,finished_at)
         VALUES($1,$2,'nginx:alpine',80,$3,'failed','blocked',$4,$5,now())")
            .bind(source).bind(f.service).bind(&image).bind(json!([row])).bind(json!({"image_id":image,"total":1,"blocking_count":1})).execute(&f.state.pool).await.unwrap();
        let url = format!(
            "/api/v1/services/{}/deployments/{source}/scan/override",
            f.service
        );
        let approval = json!({"image_id":image,"acknowledge":true,"reason":"Reviewed temporary release","credentials":{"password":"Long disposable GitHub password!"}});
        sqlx::query("UPDATE auth_members SET role='member' WHERE user_id=$1")
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
        assert_eq!(
            f.request("POST", path, grant.clone()).await.status,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            f.request("POST", &url, approval.clone()).await.status,
            StatusCode::FORBIDDEN
        );
        sqlx::query("UPDATE auth_members SET role='admin' WHERE user_id=$1")
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
        assert_eq!(
            f.request("POST", path, grant.clone()).await.status,
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            f.request("POST", path, grant.clone()).await.status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        let entry = f.request("GET", path, Value::Null).await.body["items"][0]["id"].clone();
        let revoke = json!({"action":"revoke","id":entry});
        assert_eq!(
            f.request(
                "POST",
                &format!(
                    "/api/v1/auth/admin/organizations/{}/scan-allowlist",
                    Uuid::new_v4()
                ),
                revoke.clone()
            )
            .await
            .status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        let mut bad = approval.clone();
        bad["credentials"]["password"] = json!("wrong");
        assert_eq!(
            f.request("POST", &url, bad).await.status,
            StatusCode::UNAUTHORIZED
        );
        let mut mismatch = approval.clone();
        mismatch["image_id"] = json!("different");
        assert_eq!(
            f.request("POST", &url, mismatch).await.status,
            StatusCode::NOT_FOUND
        );
        let queued = f.request("POST", &url, approval.clone()).await;
        assert_eq!(queued.status, StatusCode::ACCEPTED, "{}", queued.body);
        assert_eq!(
            f.request("POST", &url, approval).await.status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        let next = Uuid::parse_str(queued.body["id"].as_str().unwrap()).unwrap();
        let job:worker::Job=sqlx::query_as("SELECT d.*,p.organization_id,p.id AS project_id,e.id AS environment_id FROM deployments d JOIN applications a ON a.id=d.application_id JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id WHERE d.id=$1")
            .bind(next).fetch_one(&f.state.pool).await.unwrap();
        assert_eq!(job.pinned_image_id.as_ref(), Some(&image));
        let mut conn = f.state.pool.acquire().await.unwrap();
        assert!(resolve(&mut conn, &job, "other").await.is_err());
        assert_eq!(
            resolve(&mut conn, &job, &image)
                .await
                .unwrap()
                .exception(&row),
            Some("allowlist")
        );
        assert_eq!(
            f.request("POST", path, revoke).await.status,
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            resolve(&mut conn, &job, &image)
                .await
                .unwrap()
                .exception(&row),
            Some("override")
        );
        let count:i64=sqlx::query_scalar("SELECT count(*) FROM auth_audit WHERE scan_exception->>'image_id'=$1 AND actor_id=$2 AND organization_ref=$3")
            .bind(&image).bind(f.user).bind(f.org).fetch_one(&mut *conn).await.unwrap();
        assert_eq!(count, 3);
        assert_eq!(
            f.request("POST", path, grant).await.status,
            StatusCode::NO_CONTENT
        );
        sqlx::query("UPDATE scan_allowlist SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour'").execute(&mut *conn).await.unwrap();
        assert_eq!(
            resolve(&mut conn, &job, &image)
                .await
                .unwrap()
                .exception(&row),
            Some("override")
        );
        sqlx::query("UPDATE auth_members SET role='member' WHERE user_id=$1")
            .bind(f.user)
            .execute(&mut *conn)
            .await
            .unwrap();
        assert!(resolve(&mut conn, &job, &image).await.is_err());
        drop(conn);
        f.finish().await;
    }
}
