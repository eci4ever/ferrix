//! Advisory scans only. The deployment worker holds its exclusive lock through
//! cleanup and scanning, so the same immutable deployment owns its helper.
use super::*;
use crate::auth::scan_policy::ScanPolicy;
use sqlx::PgConnection;

async fn enqueue(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query(
        "WITH due AS (
 UPDATE auth_organizations SET rescan_next_at=now()+rescan_days*interval '24 hours'
 WHERE rescan_next_at<=now() RETURNING id)
 INSERT INTO image_rescans(organization_id,application_id,deployment_id,image_id)
 SELECT due.id,a.id,d.id,d.image_id FROM due JOIN projects p ON p.organization_id=due.id
 JOIN environments e ON e.project_id=p.id JOIN applications a ON a.environment_id=e.id
 JOIN deployments d ON d.id=a.active_deployment_id AND d.application_id=a.id
 WHERE d.status='succeeded' AND d.image_id ~ '^sha256:[a-f0-9]{64}$'
 ON CONFLICT (application_id) WHERE scan_finished_at IS NULL DO UPDATE
 SET deployment_id=excluded.deployment_id,image_id=excluded.image_id,organization_id=excluded.organization_id
 WHERE image_rescans.scan_status='queued'",
    )
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Job {
    id: Uuid,
    organization_id: Uuid,
    application_id: Uuid,
    deployment_id: Uuid,
    image_id: String,
}

async fn scan(
    state: &AppState,
    conn: &mut PgConnection,
    job: &Job,
    policy: ScanPolicy,
) -> Result<(Value, Value, bool), String> {
    let image = &job.image_id;
    let inspected = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        state.docker.inspect_image(image),
    )
    .await
    .map_err(|_| "Docker timeout")?
    .map_err(|_| "Missing image")?;
    let value = image_scan::inspect(state, job.deployment_id, job.application_id, image).await?;
    let exceptions = scan_override::allowlist(conn, job.organization_id, image).await?;
    image_scan::report(&exceptions, policy, value, image, Some(&inspected))
}

async fn claim(conn: &mut PgConnection) -> Result<Option<Job>, sqlx::Error> {
    sqlx::query("UPDATE image_rescans SET scan_status='error',scan_finished_at=now() WHERE scan_status='running'").execute(&mut *conn).await?;
    enqueue(conn).await?;
    sqlx::query_as(
        "UPDATE image_rescans SET scan_status='running',scan_started_at=now()
 WHERE id=(SELECT id FROM image_rescans WHERE scan_status='queued' ORDER BY created_at,id LIMIT 1)
 AND scan_status='queued' RETURNING *",
    )
    .fetch_optional(conn)
    .await
}

pub(super) async fn cycle(
    state: &AppState,
    conn: &mut PgConnection,
    shutdown: &mut tokio::sync::watch::Receiver<bool>,
) -> Result<bool, String> {
    let error = "Could not process scheduled scan.";
    let Some(job) = claim(conn).await.map_err(|_| error)? else {
        return Ok(false);
    };
    let policy:Option<ScanPolicy>=sqlx::query_scalar("SELECT o.scan_policy FROM auth_organizations o JOIN projects p ON p.organization_id=o.id
 JOIN environments e ON e.project_id=p.id JOIN applications a ON a.environment_id=e.id
 JOIN deployments d ON d.id=a.active_deployment_id AND d.application_id=a.id
 WHERE o.id=$1 AND o.rescan_days>0 AND a.id=$2 AND d.id=$3 AND d.image_id=$4 AND d.status='succeeded'")
 .bind(job.organization_id).bind(job.application_id).bind(job.deployment_id).bind(&job.image_id)
 .fetch_optional(&mut *conn).await.map_err(|_|error)?;
    let (status, summary, report) = if let Some(policy) = policy {
        let result = tokio::select! {
        _=shutdown.changed()=>Err("Interrupted".into()),
        result=scan(state,conn,&job,policy)=>result,
        };
        match result {
            Ok((summary, report, blocked)) => (
                if blocked { "attention" } else { "passed" },
                Some(summary),
                Some(report),
            ),
            Err(_) => ("error", None, None),
        }
    } else {
        ("skipped", None, None)
    };
    sqlx::query("UPDATE image_rescans SET scan_status=$2,scan_finished_at=now(),scan_summary=$3,scan_report=$4 WHERE id=$1")
 .bind(job.id).bind(status).bind(summary).bind(report).execute(&mut *conn).await.map_err(|_|error)?;
    // Keep ten recent attempts and the last usable result for the active deployment.
    sqlx::query("DELETE FROM image_rescans WHERE application_id=$1 AND scan_finished_at IS NOT NULL
 AND id NOT IN (SELECT id FROM image_rescans WHERE application_id=$1 ORDER BY created_at DESC LIMIT 10)
 AND id NOT IN (SELECT r.id FROM image_rescans r JOIN applications a ON a.active_deployment_id=r.deployment_id
 WHERE a.id=$1 AND r.scan_summary IS NOT NULL ORDER BY r.scan_finished_at DESC LIMIT 1)")
 .bind(job.application_id).execute(conn).await.map_err(|_|error)?;
    Ok(true)
}

pub(super) async fn details(
    State(state): State<AppState>,
    id: Identity,
    Path(scan): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let row=sqlx::query_scalar("SELECT jsonb_build_object('status',r.scan_status,'summary',r.scan_summary,'findings',r.scan_report,
 'started_at',r.scan_started_at,'finished_at',r.scan_finished_at,'can_override',false)
 FROM image_rescans r JOIN applications a ON a.id=r.application_id JOIN environments e ON e.id=a.environment_id
 JOIN projects p ON p.id=e.project_id AND p.organization_id=r.organization_id
 WHERE r.id=$1 AND r.organization_id=$2 AND ferrix_service_permission($3,$2,a.id) IS NOT NULL")
 .bind(scan).bind(id.organization_id).bind(id.user_id).fetch_optional(&state.pool).await?;
    row.map(Json)
        .ok_or(ApiError(StatusCode::NOT_FOUND, "Scan not found."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deployments::test_support::Fixture;

    #[tokio::test]
    #[ignore = "requires FERRIX_TEST_DATABASE_URL"]
    async fn scheduled_scans_and_expiry_follow_current_permissions() {
        let f = Fixture::new().await;
        let pool = &f.state.pool;
        let image = format!("sha256:{}", "a".repeat(64));
        let deployment = Uuid::new_v4();
        sqlx::query("INSERT INTO deployments(id,application_id,image,image_id,container_port,status,scan_status)
 VALUES($1,$2,'example',$3,80,'succeeded','passed')").bind(deployment).bind(f.service).bind(&image).execute(pool).await.unwrap();
        sqlx::query("UPDATE applications SET active_deployment_id=$1 WHERE id=$2")
            .bind(deployment)
            .bind(f.service)
            .execute(pool)
            .await
            .unwrap();
        let path = "/api/v1/auth/organizations/scan-schedule";
        let mut conn = pool.acquire().await.unwrap();
        assert!(claim(&mut conn).await.unwrap().is_none());
        assert_eq!(
            f.request("POST", path, json!({"rescan_days":2}))
                .await
                .status,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            f.request("POST", path, json!({"rescan_days":1}))
                .await
                .status,
            StatusCode::NO_CONTENT
        );
        enqueue(&mut conn).await.unwrap();
        // A new active deployment can supersede queued work before the next interval.
        let replacement = Uuid::new_v4();
        sqlx::query("INSERT INTO deployments(id,application_id,image,image_id,container_port,status,scan_status)
            VALUES($1,$2,'replacement',$3,80,'succeeded','passed')").bind(replacement).bind(f.service).bind(&image).execute(pool).await.unwrap();
        sqlx::query("UPDATE applications SET active_deployment_id=$1 WHERE id=$2")
            .bind(replacement)
            .bind(f.service)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE auth_organizations SET rescan_next_at=now() WHERE id=$1")
            .bind(f.org)
            .execute(pool)
            .await
            .unwrap();
        let job = claim(&mut conn).await.unwrap().unwrap();
        assert_eq!(job.deployment_id, replacement);
        assert_eq!(job.image_id, image);
        sqlx::query("UPDATE image_rescans SET scan_status='attention',scan_finished_at=now(),scan_summary=$1,scan_report='[]' WHERE id=$2").bind(json!({"counts":{"HIGH":4}})).bind(job.id).execute(pool).await.unwrap();
        assert!(claim(&mut conn).await.unwrap().is_none());
        assert_eq!(
            f.request("POST", path, json!({"rescan_days":7}))
                .await
                .status,
            StatusCode::NO_CONTENT
        );
        assert!(claim(&mut conn).await.unwrap().is_some());
        assert!(claim(&mut conn).await.unwrap().is_none());
        sqlx::query("UPDATE auth_members SET role='admin' WHERE user_id=$1")
            .bind(f.user)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE auth_organizations SET rescan_next_at=now() WHERE id=$1")
            .bind(f.org)
            .execute(pool)
            .await
            .unwrap();
        enqueue(&mut conn).await.unwrap();
        assert_eq!(
            f.request("POST", path, json!({"rescan_days":0}))
                .await
                .status,
            StatusCode::NO_CONTENT
        );
        assert!(claim(&mut conn).await.unwrap().is_none());
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM auth_audit WHERE organization_id=$1 AND action LIKE 'organization.scan_schedule_changed.%'").bind(f.org).fetch_one(pool).await.unwrap(),3);
        drop(conn);
        let details = format!("/api/v1/security-center/rescans/{}", job.id);
        assert_eq!(
            f.request("GET", &details, Value::Null).await.body["can_override"],
            false
        );
        assert_eq!(
            f.request("GET", "/api/v1/security-center", Value::Null)
                .await
                .body["high"],
            4
        );
        assert_eq!(
            f.request(
                "GET",
                "/api/v1/security-center?tab=history&q=scheduled",
                Value::Null
            )
            .await
            .body["total"],
            2
        );
        sqlx::query(
            "INSERT INTO scan_allowlist(id,organization_id,image_id,cve,reason,expires_at) VALUES
 (gen_random_uuid(),$1,$2,'CVE-2026-1234','PRIVATE',now()+interval '1 hour'),
 (gen_random_uuid(),$1,$2,'CVE-2026-9999','PRIVATE',now()+interval '8 days')",
        )
        .bind(f.org)
        .bind(image)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query("INSERT INTO notification_webhooks(organization_id,enabled,config_cipher,revision) VALUES($1,true,'test',gen_random_uuid())").bind(f.org).execute(pool).await.unwrap();
        for _ in 0..2 {
            crate::notifications::remind(pool).await.unwrap();
        }
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT count(*) FROM notification_deliveries")
                .fetch_one(pool)
                .await
                .unwrap(),
            0
        );
        let inbox = "/api/v1/notifications";
        let r = f.request("GET", inbox, Value::Null).await.body;
        assert_eq!(r["unread"], 1);
        assert!(!r.to_string().contains("PRIVATE"));
        let nid = r["notifications"][0]["id"].as_str().unwrap();
        sqlx::query("UPDATE auth_members SET role='member' WHERE user_id=$1")
            .bind(f.user)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE auth_organizations SET restrict_member_resources=true WHERE id=$1")
            .bind(f.org)
            .execute(pool)
            .await
            .unwrap();
        assert_eq!(f.request("GET", inbox, Value::Null).await.body["unread"], 0);
        assert_eq!(
            f.request("POST", &format!("{inbox}/{nid}/read"), Value::Null)
                .await
                .status,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            f.request("POST", path, json!({"rescan_days":0}))
                .await
                .status,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            f.request("GET", &details, Value::Null).await.status,
            StatusCode::NOT_FOUND
        );
        sqlx::query("INSERT INTO service_assignments(organization_id,service_id,user_id,permission) VALUES($1,$2,$3,'viewer')").bind(f.org).bind(f.service).bind(f.user).execute(pool).await.unwrap();
        assert_eq!(
            f.request("GET", &details, Value::Null).await.status,
            StatusCode::OK
        );
        assert_eq!(f.request("GET", inbox, Value::Null).await.body["unread"], 0);
        sqlx::query("DELETE FROM scan_allowlist")
            .execute(pool)
            .await
            .unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM notifications WHERE scan_grant_id IS NOT NULL"
            )
            .fetch_one(pool)
            .await
            .unwrap(),
            0
        );
        f.finish().await;
    }
}
