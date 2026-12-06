//! Owner/admin-managed commands in an owned service container. No host shell or elevated exec.
use super::*;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
mod runner;
#[cfg(test)]
mod tests;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    name: String,
    command: String,
    cron: String,
    timezone: String,
    enabled: bool,
    timeout_seconds: u32,
    max_retries: u32,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    revision: Option<Uuid>,
    #[serde(flatten)]
    config: Config,
}
#[derive(sqlx::FromRow)]
struct Job {
    id: Uuid,
    application_id: Uuid,
    revision: Uuid,
    config_cipher: Vec<u8>,
    next_run_at: Option<DateTime<Utc>>,
    enabled: bool,
}
fn purpose(app: Uuid, job: Uuid) -> String {
    format!("container-job:{app}:{job}")
}
fn decode(state: &AppState, app: Uuid, job: Uuid, cipher: &[u8]) -> Result<Config, ApiError> {
    let bytes = crate::operations::crypt(state, &purpose(app, job), cipher, false)?;
    serde_json::from_slice(&bytes)
        .map_err(|_| invalid("Could not read scheduled job configuration."))
}

fn validate(config: &Config) -> Result<DateTime<Utc>, ApiError> {
    if config.name.trim().is_empty()
        || config.name.len() > 80
        || config.name.chars().any(char::is_control)
        || config.command.trim().is_empty()
        || config.command.len() > 4096
        || config.command.contains('\0')
        || !(1..=300).contains(&config.timeout_seconds)
        || config.max_retries > 3
    {
        return Err(invalid(
            "Use a name up to 80 bytes, a command up to 4 KiB, timeout 1–300 seconds and 0–3 retries.",
        ));
    }
    services::schedules::next(&config.cron, &config.timezone, Utc::now())
}
async fn authorize(state: &AppState, id: &Identity, app: Uuid) -> Result<(), ApiError> {
    id.manager()?;
    if id.session_id.is_nil() {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Scheduled jobs require an organization manager browser session.",
        ));
    }
    app_access(state, id, app).await?;
    Ok(())
}
pub(super) fn routes(state: AppState) -> Router<AppState> {
    Router::new()
        .route("/services/{id}/jobs", get(list).post(create))
        .route(
            "/services/{id}/jobs/{job}",
            axum::routing::put(save).delete(remove),
        )
        .route("/services/{id}/jobs/{job}/run", post(run_now))
        .route("/services/{id}/jobs/runs/{run}", get(detail))
        .route_layer(axum::middleware::from_fn_with_state(
            state,
            crate::auth::sessions::protect,
        ))
}
async fn list(
    State(state): State<AppState>,
    id: Identity,
    Path(app): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    authorize(&state, &id, app).await?;
    let rows: Vec<Job> = sqlx::query_as("SELECT id,application_id,revision,config_cipher,next_run_at,enabled FROM container_jobs WHERE application_id=$1 ORDER BY created_at,id").bind(app).fetch_all(&state.pool).await?;
    let mut jobs = Vec::new();
    for row in rows {
        let mut config = decode(&state, row.application_id, row.id, &row.config_cipher)?;
        // Platform recovery pauses the authoritative policy without rewriting encrypted snapshots.
        config.enabled = row.enabled;
        jobs.push(json!({"id":row.id,"revision":row.revision,"next_run_at":row.next_run_at,"config":config}));
    }
    let runs:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',r.id,'job_id',r.job_id,'name',j.name,'status',r.status,'attempts',r.attempts,'scheduled_at',r.scheduled_at,'started_at',r.started_at,'finished_at',r.finished_at,'next_attempt_at',r.next_attempt_at,'exit_code',r.exit_code,'message',r.message,'trigger_kind',r.trigger_kind) FROM container_job_runs r JOIN container_jobs j ON j.id=r.job_id WHERE r.application_id=$1 ORDER BY r.scheduled_at DESC,r.id DESC LIMIT 50").bind(app).fetch_all(&state.pool).await?;
    Ok(Json(json!({"jobs":jobs,"runs":runs})))
}
async fn audit(
    tx: &mut sqlx::PgConnection,
    id: &Identity,
    app: Uuid,
    action: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO auth_audit(id,user_id,organization_id,action,target_id) VALUES($1,$2,$3,$4,$5)").bind(Uuid::new_v4()).bind(id.user_id).bind(id.organization_id).bind(action).bind(app).execute(tx).await?;
    Ok(())
}
async fn create(
    State(state): State<AppState>,
    id: Identity,
    Path(app): Path<Uuid>,
    Json(input): Json<Save>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let job = Uuid::new_v4();
    if input.revision.is_some() {
        return Err(invalid("New jobs must not specify a revision."));
    }
    let revision = store(&state, &id, app, job, input, true).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id":job,"revision":revision})),
    ))
}
async fn save(
    State(state): State<AppState>,
    id: Identity,
    Path((app, job)): Path<(Uuid, Uuid)>,
    Json(input): Json<Save>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        json!({"revision":store(&state,&id,app,job,input,false).await?}),
    ))
}
async fn store(
    state: &AppState,
    id: &Identity,
    app: Uuid,
    job: Uuid,
    input: Save,
    create: bool,
) -> Result<Uuid, ApiError> {
    authorize(state, id, app).await?;
    let next = validate(&input.config)?;
    let cipher = crate::operations::crypt(
        state,
        &purpose(app, job),
        &serde_json::to_vec(&input.config).map_err(|_| invalid("Invalid job."))?,
        true,
    )?;
    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT id FROM applications WHERE id=$1 FOR UPDATE")
        .bind(app)
        .execute(&mut *tx)
        .await?;
    project_bundles::lock_app(&mut tx, app, id.organization_id).await?;
    let revision = Uuid::new_v4();
    if create {
        let count: i64 =
            sqlx::query_scalar("SELECT count(*) FROM container_jobs WHERE application_id=$1")
                .bind(app)
                .fetch_one(&mut *tx)
                .await?;
        if count >= 10 {
            return Err(invalid("Each service can have at most ten scheduled jobs."));
        }
        sqlx::query("INSERT INTO container_jobs(id,application_id,name,cron,timezone,enabled,config_cipher,revision,configured_by,next_run_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)").bind(job).bind(app).bind(&input.config.name).bind(&input.config.cron).bind(&input.config.timezone).bind(input.config.enabled).bind(cipher).bind(revision).bind(id.user_id).bind(input.config.enabled.then_some(next)).execute(&mut *tx).await?;
    } else {
        let changed=sqlx::query("UPDATE container_jobs SET name=$3,cron=$4,timezone=$5,enabled=$6,config_cipher=$7,revision=$8,configured_by=$9,next_run_at=$10,updated_at=now() WHERE id=$1 AND application_id=$2 AND revision=$11").bind(job).bind(app).bind(&input.config.name).bind(&input.config.cron).bind(&input.config.timezone).bind(input.config.enabled).bind(cipher).bind(revision).bind(id.user_id).bind(input.config.enabled.then_some(next)).bind(input.revision).execute(&mut *tx).await?;
        if changed.rows_affected() != 1 {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "Job changed or was removed. Reload jobs before saving.",
            ));
        }
        sqlx::query("UPDATE container_job_runs SET status='skipped',message='Job settings changed.',finished_at=now() WHERE job_id=$1 AND status='queued'").bind(job).execute(&mut *tx).await?;
    }
    audit(
        &mut tx,
        id,
        app,
        if create { "job.created" } else { "job.updated" },
    )
    .await?;
    tx.commit().await?;
    Ok(revision)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revision {
    revision: Uuid,
}
async fn remove(
    State(state): State<AppState>,
    id: Identity,
    Path((app, job)): Path<(Uuid, Uuid)>,
    Json(input): Json<Revision>,
) -> Result<StatusCode, ApiError> {
    authorize(&state, &id, app).await?;
    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT id FROM applications WHERE id=$1 FOR UPDATE")
        .bind(app)
        .execute(&mut *tx)
        .await?;
    let active: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM container_job_runs WHERE job_id=$1 AND application_id=$2 AND status='running')",
    )
    .bind(job)
    .bind(app)
    .fetch_one(&mut *tx)
    .await?;
    if active {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Wait for the running job to finish before deleting it.",
        ));
    }
    let result =
        sqlx::query("DELETE FROM container_jobs WHERE id=$1 AND application_id=$2 AND revision=$3")
            .bind(job)
            .bind(app)
            .bind(input.revision)
            .execute(&mut *tx)
            .await?;
    if result.rows_affected() != 1 {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Job changed or was removed. Reload jobs.",
        ));
    }
    audit(&mut tx, &id, app, "job.deleted").await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn run_now(
    State(state): State<AppState>,
    id: Identity,
    Path((app, job)): Path<(Uuid, Uuid)>,
    Json(input): Json<Revision>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    authorize(&state, &id, app).await?;
    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT id FROM applications WHERE id=$1 FOR UPDATE")
        .bind(app)
        .execute(&mut *tx)
        .await?;
    let pending:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM container_job_runs WHERE application_id=$1 AND status IN ('queued','running'))").bind(app).fetch_one(&mut *tx).await?;
    if pending {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "This service already has a queued or running job.",
        ));
    }
    let run = Uuid::new_v4();
    let inserted=sqlx::query("INSERT INTO container_job_runs(id,job_id,application_id,revision,config_cipher,trigger_kind,scheduled_at) SELECT $1,id,application_id,revision,config_cipher,'manual',now() FROM container_jobs WHERE id=$2 AND application_id=$3 AND revision=$4").bind(run).bind(job).bind(app).bind(input.revision).execute(&mut *tx).await?;
    if inserted.rows_affected() != 1 {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Job changed or was removed. Reload jobs.",
        ));
    }
    audit(&mut tx, &id, app, "job.queued").await?;
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, Json(json!({"id":run}))))
}
async fn detail(
    State(state): State<AppState>,
    id: Identity,
    Path((app, run)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    authorize(&state, &id, app).await?;
    let cipher: Option<Option<Vec<u8>>> = sqlx::query_scalar(
        "SELECT output_cipher FROM container_job_runs WHERE id=$1 AND application_id=$2",
    )
    .bind(run)
    .bind(app)
    .fetch_optional(&state.pool)
    .await?;
    let output = match cipher.ok_or_else(missing)? {
        Some(cipher) => String::from_utf8_lossy(&crate::operations::crypt(
            &state,
            &format!("container-job-output:{app}:{run}"),
            &cipher,
            false,
        )?)
        .into_owned(),
        None => String::new(),
    };
    Ok(Json(json!({"output":output})))
}
pub(super) use runner::run;
