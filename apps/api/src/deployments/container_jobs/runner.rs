use super::*;
use bollard::exec::{CreateExecOptions, StartExecOptions, StartExecResults};
use futures_util::StreamExt;
use std::time::Duration;

const OUTPUT_LIMIT: usize = 8192;
#[derive(sqlx::FromRow)]
struct Run {
    id: Uuid,
    job_id: Uuid,
    application_id: Uuid,
    revision: Uuid,
    config_cipher: Vec<u8>,
    attempts: i32,
    exec_id: Option<String>,
    container_id: Option<String>,
}
impl Run {
    fn config(&self, state: &AppState) -> Result<Config, ApiError> {
        decode(
            state,
            &Job {
                id: self.job_id,
                application_id: self.application_id,
                revision: self.revision,
                config_cipher: self.config_cipher.clone(),
                next_run_at: None,
            },
        )
    }
}
const RUN_COLUMNS: &str =
    "id,job_id,application_id,revision,config_cipher,attempts,exec_id,container_id";
async fn actor(state: &AppState, job: Uuid) -> Result<Option<Identity>, sqlx::Error> {
    sqlx::query_as("SELECT '00000000-0000-0000-0000-000000000000'::uuid AS session_id,u.id AS user_id,u.name,u.email,u.system_role,o.id AS organization_id,o.name AS organization_name,m.role,now() AS authenticated_at,now()+interval '1 hour' AS expires_at FROM container_jobs j JOIN applications a ON a.id=j.application_id JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id JOIN auth_organizations o ON o.id=p.organization_id JOIN auth_users u ON u.id=j.configured_by JOIN auth_members m ON m.user_id=u.id AND m.organization_id=o.id WHERE j.id=$1 AND m.role IN ('owner','admin') AND NOT auth_user_banned(u.banned,u.ban_expires_at)").bind(job).fetch_optional(&state.pool).await
}
async fn enqueue(state: &AppState) -> Result<(), ApiError> {
    let rows:Vec<(Uuid,Uuid,Uuid,DateTime<Utc>,String,String)>=sqlx::query_as("SELECT id,application_id,revision,next_run_at,cron,timezone FROM container_jobs WHERE enabled AND next_run_at<=now() ORDER BY next_run_at,id LIMIT 20").fetch_all(&state.pool).await?;
    for (job, app, revision, due, cron, zone) in rows {
        let next = services::schedules::next(&cron, &zone, Utc::now())?;
        let mut tx = state.pool.begin().await?;
        sqlx::query("SELECT id FROM applications WHERE id=$1 FOR UPDATE")
            .bind(app)
            .execute(&mut *tx)
            .await?;
        let updated=sqlx::query("UPDATE container_jobs SET next_run_at=$4 WHERE id=$1 AND revision=$2 AND next_run_at=$3 AND enabled").bind(job).bind(revision).bind(due).bind(next).execute(&mut *tx).await?;
        if updated.rows_affected() == 1 {
            sqlx::query("INSERT INTO container_job_runs(id,job_id,application_id,revision,config_cipher,trigger_kind,scheduled_at,status,message,finished_at) SELECT $1,id,application_id,revision,config_cipher,'cron',$2,CASE WHEN $2<now()-interval '10 minutes' OR EXISTS(SELECT 1 FROM container_job_runs WHERE job_id=$3 AND status IN ('queued','running')) THEN 'skipped' ELSE 'queued' END,CASE WHEN $2<now()-interval '10 minutes' THEN 'Missed occurrence skipped after downtime.' WHEN EXISTS(SELECT 1 FROM container_job_runs WHERE job_id=$3 AND status IN ('queued','running')) THEN 'Previous occurrence is still queued or running.' END,CASE WHEN $2<now()-interval '10 minutes' OR EXISTS(SELECT 1 FROM container_job_runs WHERE job_id=$3 AND status IN ('queued','running')) THEN now() END FROM container_jobs WHERE id=$3 ON CONFLICT DO NOTHING").bind(Uuid::new_v4()).bind(due).bind(job).execute(&mut *tx).await?;
        }
        tx.commit().await?;
    }
    // Retain at most 500 finished occurrences per job and at most 30 days, deleting in batches.
    sqlx::query("DELETE FROM container_job_runs WHERE id IN (SELECT id FROM (SELECT id,finished_at,row_number() OVER(PARTITION BY job_id ORDER BY scheduled_at DESC) AS n FROM container_job_runs WHERE finished_at IS NOT NULL) r WHERE finished_at<now()-interval '30 days' OR n>500 LIMIT 500)").execute(&state.pool).await?;
    Ok(())
}
async fn finish(
    state: &AppState,
    run: &Run,
    code: Option<i64>,
    output: Option<&str>,
    message: &str,
    allow_retry: bool,
) -> Result<(), ApiError> {
    let config = run.config(state)?;
    let status = match code {
        Some(0) => "succeeded",
        Some(124 | 137) => "timed_out",
        _ => "failed",
    };
    let current: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM container_jobs WHERE id=$1 AND revision=$2)",
    )
    .bind(run.job_id)
    .bind(run.revision)
    .fetch_one(&state.pool)
    .await?;
    let retry = allow_retry
        && current
        && code.is_some_and(|c| c != 0 && c != 125)
        && run.attempts <= config.max_retries as i32
        && actor(state, run.job_id).await?.is_some();
    let cipher = output
        .map(|output| {
            crate::operations::crypt(
                state,
                &format!("container-job-output:{}:{}", run.application_id, run.id),
                output.as_bytes(),
                true,
            )
        })
        .transpose()?;
    let mut tx = state.pool.begin().await?;
    sqlx::query("UPDATE container_job_runs SET status=$2,exit_code=$3,output_cipher=coalesce($4,output_cipher),message=$5,next_attempt_at=now()+interval '1 minute',finished_at=CASE WHEN $2='queued' THEN NULL ELSE now() END WHERE id=$1 AND status='running'").bind(run.id).bind(if retry{"queued"}else{status}).bind(code).bind(cipher).bind(message).execute(&mut *tx).await?;
    if let Some(id) = actor(state, run.job_id).await? {
        audit(
            &mut tx,
            &id,
            run.application_id,
            if retry {
                "job.retry_queued"
            } else {
                "job.finished"
            },
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}
async fn recover(state: &AppState) -> Result<(), ApiError> {
    let runs:Vec<Run>=sqlx::query_as(&format!("SELECT {RUN_COLUMNS} FROM container_job_runs WHERE status='running' ORDER BY started_at LIMIT 10")).fetch_all(&state.pool).await?;
    for run in runs {
        if let Some(exec) = &run.exec_id {
            match tokio::time::timeout(Duration::from_secs(5), state.docker.inspect_exec(exec))
                .await
            {
                Ok(Ok(info)) if info.running == Some(false) => {
                    // Uncertain starts (no exit code) never retry. Completed Docker execs can be classified.
                    finish(
                        state,
                        &run,
                        info.exit_code,
                        None,
                        "Recovered interrupted observation; output may be incomplete.",
                        info.exit_code.is_some(),
                    )
                    .await?;
                }
                _ => {
                    // Fail closed while execution is uncertain; do not overlap or retry a possibly-live command.
                    if let Some(container) = &run.container_id {
                        let stopped = match tokio::time::timeout(
                            Duration::from_secs(5),
                            state.docker.inspect_container(container, None),
                        )
                        .await
                        {
                            Ok(Ok(info)) => info
                                .state
                                .as_ref()
                                .is_some_and(|s| s.running == Some(false)),
                            Ok(Err(bollard::errors::Error::DockerResponseServerError {
                                status_code: 404,
                                ..
                            })) => true,
                            _ => false,
                        };
                        if stopped {
                            finish(state,&run,None,None,"Service stopped before the job result could be confirmed; not retried.",false).await?;
                        }
                    }
                }
            }
        } else {
            finish(
                state,
                &run,
                None,
                None,
                "Execution interrupted before start was registered; not retried.",
                false,
            )
            .await?;
        }
    }
    Ok(())
}
async fn execute(state: &AppState, mut run: Run) -> Result<(), ApiError> {
    let config = run.config(state)?;
    let Some(identity) = actor(state, run.job_id).await? else {
        sqlx::query("UPDATE container_job_runs SET status='skipped',message='The job owner no longer has permission.',finished_at=now() WHERE id=$1 AND status='queued'").bind(run.id).execute(&state.pool).await?;
        return Ok(());
    };
    let mut tx = state.pool.begin().await?;
    sqlx::query("SET LOCAL lock_timeout='500ms'")
        .execute(&mut *tx)
        .await?;
    let active: Option<Option<String>> =
        sqlx::query_scalar("SELECT active_container_id FROM applications WHERE id=$1 FOR UPDATE")
            .bind(run.application_id)
            .fetch_optional(&mut *tx)
            .await?;
    project_bundles::lock_app(&mut tx, run.application_id, identity.organization_id).await?;
    backups::ensure_idle(&mut tx, run.application_id).await?;
    backups::ensure_restored(&mut tx, run.application_id).await?;
    let pending:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM deployments WHERE application_id=$1 AND (status IN ('queued','running') OR restore_container_id IS NOT NULL))").bind(run.application_id).fetch_one(&mut *tx).await?;
    if pending {
        return Ok(());
    }
    let Some(container) = active.flatten() else {
        sqlx::query("UPDATE container_job_runs SET status='skipped',message='Service is not deployed.',finished_at=now() WHERE id=$1").bind(run.id).execute(&mut *tx).await?;
        tx.commit().await?;
        return Ok(());
    };
    let info = worker::inspect_owned(state, run.application_id, &container).await?;
    if !info.state.is_some_and(|s| s.running == Some(true)) {
        sqlx::query("UPDATE container_job_runs SET status='skipped',message='Service is stopped.',finished_at=now() WHERE id=$1").bind(run.id).execute(&mut *tx).await?;
        tx.commit().await?;
        return Ok(());
    }
    // Lock the policy while claiming so a concurrent edit cannot launch an obsolete command.
    let valid:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM container_jobs j JOIN container_job_runs r ON r.job_id=j.id WHERE r.id=$1 AND r.status='queued' AND j.revision=r.revision AND (j.enabled OR r.trigger_kind='manual'))").bind(run.id).fetch_one(&mut *tx).await?;
    if !valid {
        return Ok(());
    }
    run.attempts += 1;
    sqlx::query("UPDATE container_job_runs SET status='running',attempts=attempts+1,started_at=now(),finished_at=NULL,exec_id=NULL,container_id=$2,exit_code=NULL,output_cipher=NULL WHERE id=$1 AND status='queued'").bind(run.id).bind(&container).execute(&mut *tx).await?;
    audit(&mut tx, &identity, run.application_id, "job.started").await?;
    tx.commit().await?;
    let options=CreateExecOptions {
        attach_stdout:Some(true),attach_stderr:Some(true),attach_stdin:Some(false),tty:Some(false),privileged:Some(false),
        // GNU timeout signals the foreground process group and survives API shutdown.
        cmd:Some(vec!["/bin/sh".to_owned(),"-c".into(),"case \"$(timeout --version 2>/dev/null)\" in *\"GNU coreutils\"*) ;; *) echo 'Scheduled jobs require /bin/sh and GNU coreutils timeout.' >&2; exit 125 ;; esac; exec timeout --signal=TERM --kill-after=5s \"$1\" /bin/sh -c \"$2\"".into(),"ferrix-job".into(),config.timeout_seconds.to_string(),config.command]),
        ..Default::default()
    };
    let exec = match tokio::time::timeout(
        Duration::from_secs(10),
        state.docker.create_exec(&container, options),
    )
    .await
    {
        Ok(Ok(exec)) => exec,
        _ => {
            finish(
                state,
                &run,
                None,
                None,
                "Could not create /bin/sh execution. Check the service image and Docker.",
                false,
            )
            .await?;
            return Ok(());
        }
    };
    // Store the exact exec ID before starting, so recovery never blindly re-executes a command.
    sqlx::query("UPDATE container_job_runs SET exec_id=$2 WHERE id=$1")
        .bind(run.id)
        .bind(&exec.id)
        .execute(&state.pool)
        .await?;
    let mut output = Vec::new();
    let observation = tokio::time::timeout(
        Duration::from_secs(config.timeout_seconds as u64 + 20),
        async {
            let attached = state
                .docker
                .start_exec(
                    &exec.id,
                    Some(StartExecOptions {
                        tty: false,
                        ..Default::default()
                    }),
                )
                .await
                .map_err(|_| ())?;
            let StartExecResults::Attached {
                output: mut stream, ..
            } = attached
            else {
                return Err(());
            };
            while let Some(chunk) = stream.next().await {
                let bytes = chunk.map_err(|_| ())?.into_bytes();
                let remaining = OUTPUT_LIMIT.saturating_sub(output.len());
                output.extend_from_slice(&bytes[..remaining.min(bytes.len())]);
            }
            state.docker.inspect_exec(&exec.id).await.map_err(|_| ())
        },
    )
    .await;
    let mut text = String::from_utf8_lossy(&output).into_owned();
    if text.len() > OUTPUT_LIMIT {
        let mut end = OUTPUT_LIMIT;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
    if let Ok(Ok(info)) = observation
        && info.running == Some(false)
    {
        finish(
            state,
            &run,
            info.exit_code,
            Some(&text),
            if output.len() >= OUTPUT_LIMIT {
                "Output limited to 8 KiB; latest attempt shown."
            } else {
                "Latest attempt completed."
            },
            true,
        )
        .await?;
    } else {
        let cipher = crate::operations::crypt(
            state,
            &format!("container-job-output:{}:{}", run.application_id, run.id),
            text.as_bytes(),
            true,
        )?;
        sqlx::query("UPDATE container_job_runs SET output_cipher=$2,message='Execution result is uncertain; waiting for Docker confirmation before retrying.' WHERE id=$1 AND status='running'").bind(run.id).bind(cipher).execute(&state.pool).await?;
    }
    Ok(())
}
pub(super) async fn cycle(state: &AppState) -> Result<(), ApiError> {
    enqueue(state).await?;
    recover(state).await?;
    sqlx::query("UPDATE container_job_runs r SET status='skipped',message='Job changed or queue occurrence expired.',finished_at=now() WHERE status='queued' AND (scheduled_at<now()-interval '10 minutes' OR NOT EXISTS(SELECT 1 FROM container_jobs j WHERE j.id=r.job_id AND j.revision=r.revision AND (j.enabled OR r.trigger_kind='manual')))").execute(&state.pool).await?;
    let run:Option<Run>=sqlx::query_as(&format!("SELECT {RUN_COLUMNS} FROM container_job_runs r WHERE status='queued' AND next_attempt_at<=now() AND NOT EXISTS(SELECT 1 FROM container_job_runs active WHERE active.application_id=r.application_id AND active.status='running') ORDER BY scheduled_at,id LIMIT 1")).fetch_optional(&state.pool).await?;
    if let Some(run) = run {
        sqlx::query("UPDATE container_job_runs SET next_attempt_at=now()+interval '15 seconds' WHERE id=$1 AND status='queued'").bind(run.id).execute(&state.pool).await?;
        execute(state, run).await?;
    }
    Ok(())
}
pub(in crate::deployments) async fn run(
    state: AppState,
    mut stop: tokio::sync::watch::Receiver<bool>,
) {
    loop {
        if *stop.borrow() {
            return;
        }
        let work = async {
            let Some(_activity) = crate::self_update::activity().await else {
                return Ok::<(), ApiError>(());
            };
            let mut conn = state.pool.acquire().await?;
            // Discard the session on cancellation to release advisory locks even during shutdown.
            conn.close_on_drop();
            let locked:bool=sqlx::query_scalar("SELECT pg_try_advisory_lock(hashtextextended(current_database()||':'||current_schema()||':ferrix-container-jobs',0))").fetch_one(&mut *conn).await?;
            if !locked {
                return Ok(());
            }
            enqueue(&state).await?;
            // Share the lifecycle worker lock: background deploy/backup work must not race exec.
            let lifecycle:bool=sqlx::query_scalar("SELECT pg_try_advisory_lock(hashtextextended(current_database()||':'||current_schema()||':ferrix-deploy',0))").fetch_one(&mut *conn).await?;
            if !lifecycle {
                return Ok(());
            }
            cycle(&state).await
        };
        tokio::select! {result=work=>{if result.is_err(){tracing::debug!("Container job processing deferred; retrying");}},_=stop.changed()=>return}
        tokio::select! {_=tokio::time::sleep(Duration::from_secs(5))=>{},_=stop.changed()=>return}
    }
}
