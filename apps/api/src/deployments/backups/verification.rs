//! Verify the stored artifact without invoking a database client or a restore.
use super::*;

pub(in crate::deployments) async fn queue(
    State(state): State<AppState>,
    id: Identity,
    Path(backup): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    id.manager()?;
    id.fresh()?;
    let changed=sqlx::query("UPDATE database_jobs j SET verification_status='queued',verification_requested_at=now(),
 verification_user=$2,verification_org=$3,verification_finished_at=NULL
 FROM applications a JOIN environments e ON a.environment_id=e.id JOIN projects p ON p.id=e.project_id
 JOIN auth_members m ON m.organization_id=p.organization_id
 WHERE j.id=$1 AND j.application_id=a.id AND p.organization_id=$3 AND m.user_id=$2 AND m.role IN ('owner','admin')
 AND j.operation='backup' AND j.status='succeeded' AND j.pruned_at IS NULL AND NOT j.pruning
 AND j.size_bytes IS NOT NULL AND j.sha256 IS NOT NULL AND j.verification_status NOT IN ('queued','running')")
 .bind(backup).bind(id.user_id).bind(id.organization_id).execute(&state.pool).await?;
    if changed.rows_affected() == 0 {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "Backup unavailable or already queued.",
        ));
    }
    Ok(StatusCode::ACCEPTED)
}

#[derive(sqlx::FromRow)]
struct Check {
    #[sqlx(flatten)]
    job: Job,
    size_bytes: i64,
    sha256: String,
    allowed: bool,
    verification_status: String,
}

pub(in crate::deployments) async fn cycle(
    state: &AppState,
    conn: &mut PgConnection,
    shutdown: &mut watch::Receiver<bool>,
) -> Result<bool, String> {
    // The deployment worker holds the schema lock. A running row here is interrupted work.
    let pending:Option<Check>=sqlx::query_as("SELECT j.*,EXISTS(
 SELECT 1 FROM applications a JOIN environments e ON a.environment_id=e.id JOIN projects p ON p.id=e.project_id
 JOIN auth_members m ON m.organization_id=p.organization_id JOIN auth_users u ON m.user_id=u.id
 WHERE a.id=j.application_id AND p.organization_id=j.verification_org AND u.id=j.verification_user
 AND m.role IN ('owner','admin') AND NOT auth_user_banned(u.banned,u.ban_expires_at)
 AND j.status='succeeded' AND j.pruned_at IS NULL AND NOT j.pruning) allowed
 FROM database_jobs j WHERE verification_status IN ('queued','running')
 ORDER BY verification_status DESC,verification_requested_at LIMIT 1")
 .fetch_optional(&mut *conn).await.map_err(|_|"Cannot load verification queue.")?;
    let Some(check) = pending else {
        return Ok(false);
    };
    let job = &check.job;
    let mut status = "error";
    if check.verification_status == "queued" && check.allowed {
        sqlx::query("UPDATE database_jobs SET verification_status='running' WHERE id=$1")
            .bind(job.id)
            .execute(&mut *conn)
            .await
            .map_err(|_| "Cannot start verification.")?;
        let result = tokio::select! {
        result=tokio::time::timeout(Duration::from_secs(600),remote::verify(state,job,check.size_bytes,&check.sha256))=>result.ok().and_then(Result::ok),
        _=shutdown.changed()=>None
        };
        status = match result {
            Some(true) => "verified",
            Some(false) => "mismatch",
            None => "error",
        };
    }
    if job.s3_cipher.is_none() {
        tokio::time::timeout(
            Duration::from_secs(15),
            cleanup_one(state, job, remote::transfer_name(job.id)),
        )
        .await
        .map_err(|_| "Verification cleanup timed out.")??;
    }
    sqlx::query("UPDATE database_jobs SET verification_status=$2,verification_finished_at=now() WHERE id=$1")
 .bind(job.id).bind(status).execute(conn).await.map_err(|_|"Cannot save verification result.")?;
    Ok(true)
}
