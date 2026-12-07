//! Durable timezone-aware lifecycle jobs; controls retain the same authorization and writer locks.
use super::*;
use chrono::{DateTime, Utc};
use croner::Cron;
use std::str::FromStr;
#[derive(Serialize, Deserialize, sqlx::FromRow)]
#[serde(deny_unknown_fields)]
struct Policy {
    enabled: bool,
    start_cron: String,
    stop_cron: String,
    timezone: String,
}
pub(in crate::deployments) fn next(
    cron: &str,
    zone: &str,
    now: DateTime<Utc>,
) -> Result<DateTime<Utc>, ApiError> {
    if cron.len() > 128 || cron.split_whitespace().count() != 5 {
        return Err(invalid("Use a five-field cron expression."));
    }
    let tz = chrono_tz::Tz::from_str(zone).map_err(|_| invalid("Use a valid IANA timezone."))?;
    Cron::from_str(cron)
        .map_err(|_| invalid("Invalid cron expression."))?
        .find_next_occurrence(&now.with_timezone(&tz), false)
        .map(|t| t.with_timezone(&Utc))
        .map_err(|_| invalid("No upcoming schedule occurrence."))
}
pub(super) fn routes(state: AppState) -> Router<AppState> {
    Router::new()
        .route("/services/{id}/schedule", get(read).post(save))
        .route_layer(axum::middleware::from_fn_with_state(
            state,
            crate::auth::sessions::protect,
        ))
}
async fn read(
    State(state): State<AppState>,
    id: Identity,
    Path(app): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    id.manager()?;
    app_access(&state, &id, app).await?;
    let policy: Option<Value> = sqlx::query_scalar(
        "SELECT to_jsonb(s)-'configured_by' FROM service_schedules s WHERE application_id=$1",
    )
    .bind(app)
    .fetch_optional(&state.pool)
    .await?;
    let runs:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(r) FROM service_schedule_runs r WHERE application_id=$1 ORDER BY scheduled_at DESC LIMIT 30").bind(app).fetch_all(&state.pool).await?;
    Ok(Json(
        json!({"policy":policy.unwrap_or(json!({"enabled":false,"start_cron":"0 8 * * 1-5","stop_cron":"0 18 * * 1-5","timezone":"UTC"})),"runs":runs}),
    ))
}
async fn save(
    State(state): State<AppState>,
    id: Identity,
    Path(app): Path<Uuid>,
    Json(input): Json<Policy>,
) -> Result<StatusCode, ApiError> {
    id.manager()?;
    app_access(&state, &id, app).await?;
    let now = Utc::now();
    let start = next(&input.start_cron, &input.timezone, now)?;
    let stop = next(&input.stop_cron, &input.timezone, now)?;
    if start == stop {
        return Err(invalid(
            "Start and stop schedules must not run at the same time.",
        ));
    }
    let mut tx = state.pool.begin().await?;
    sqlx::query("INSERT INTO service_schedules(application_id,enabled,start_cron,stop_cron,timezone,configured_by,next_start_at,next_stop_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(application_id) DO UPDATE SET enabled=EXCLUDED.enabled,start_cron=EXCLUDED.start_cron,stop_cron=EXCLUDED.stop_cron,timezone=EXCLUDED.timezone,configured_by=EXCLUDED.configured_by,next_start_at=EXCLUDED.next_start_at,next_stop_at=EXCLUDED.next_stop_at,updated_at=now()")
        .bind(app).bind(input.enabled).bind(input.start_cron).bind(input.stop_cron).bind(input.timezone).bind(id.user_id).bind(if input.enabled{Some(start)}else{None}).bind(if input.enabled{Some(stop)}else{None}).execute(&mut *tx).await?;
    sqlx::query("UPDATE service_schedule_runs SET status='skipped',message='Schedule settings changed.',finished_at=now() WHERE application_id=$1 AND status='queued'").bind(app).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
// Re-read current membership and ban state: saving a schedule never grants permanent authority.
async fn actor(state: &AppState, app: Uuid) -> Result<Option<Identity>, sqlx::Error> {
    sqlx::query_as("SELECT '00000000-0000-0000-0000-000000000000'::uuid AS session_id,u.id AS user_id,u.name,u.email,u.system_role,o.id AS organization_id,o.name AS organization_name,m.role,now() AS authenticated_at,now()+interval '1 hour' AS expires_at FROM service_schedules s JOIN applications a ON a.id=s.application_id JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id JOIN auth_organizations o ON o.id=p.organization_id JOIN auth_users u ON u.id=s.configured_by JOIN auth_members m ON m.user_id=u.id AND m.organization_id=o.id WHERE a.id=$1 AND s.enabled AND m.role IN ('owner','admin') AND NOT auth_user_banned(u.banned,u.ban_expires_at)").bind(app).fetch_optional(&state.pool).await
}
pub(in crate::deployments) async fn cycle(
    state: &AppState,
    conn: &mut sqlx::PgConnection,
) -> Result<(), String> {
    let result=async {
        let rows:Vec<(Uuid,String,String,DateTime<Utc>)>=sqlx::query_as("SELECT application_id,'start',timezone,next_start_at FROM service_schedules WHERE enabled AND next_start_at<=now() UNION ALL SELECT application_id,'stop',timezone,next_stop_at FROM service_schedules WHERE enabled AND next_stop_at<=now() LIMIT 20").fetch_all(&mut *conn).await?;
        for (app,op,zone,due) in rows {
            let cron:String=sqlx::query_scalar(if op=="start"{"SELECT start_cron FROM service_schedules WHERE application_id=$1"}else{"SELECT stop_cron FROM service_schedules WHERE application_id=$1"}).bind(app).fetch_one(&mut *conn).await?;
            let upcoming=next(&cron,&zone,Utc::now()).map_err(|_|sqlx::Error::Protocol("Invalid saved schedule".into()))?;
            let mut tx=state.pool.begin().await?;
            sqlx::query("INSERT INTO service_schedule_runs(id,application_id,operation,scheduled_at,status,message,finished_at) VALUES($1,$2,$3,$4,CASE WHEN $4<now()-interval '10 minutes' THEN 'skipped' ELSE 'queued' END,CASE WHEN $4<now()-interval '10 minutes' THEN 'Missed occurrence skipped after downtime.' END,CASE WHEN $4<now()-interval '10 minutes' THEN now() END) ON CONFLICT DO NOTHING").bind(Uuid::new_v4()).bind(app).bind(&op).bind(due).execute(&mut *tx).await?;
            sqlx::query(if op=="start"{"UPDATE service_schedules SET next_start_at=$2 WHERE application_id=$1 AND next_start_at=$3"}else{"UPDATE service_schedules SET next_stop_at=$2 WHERE application_id=$1 AND next_stop_at=$3"}).bind(app).bind(upcoming).bind(due).execute(&mut *tx).await?;tx.commit().await?;
        }
        // If cron expressions overlap on a later date, stop wins deterministically.
        sqlx::query("UPDATE service_schedule_runs r SET status='skipped',message='Stop takes precedence at this occurrence.',finished_at=now() WHERE r.operation='start' AND r.status='queued' AND EXISTS(SELECT 1 FROM service_schedule_runs s WHERE s.application_id=r.application_id AND s.scheduled_at=r.scheduled_at AND s.operation='stop')").execute(&mut *conn).await?;
        // A crashed operation is idempotent; retry it through the ordinary runtime controls.
        let jobs:Vec<(Uuid,Uuid,String,i32,DateTime<Utc>)>=sqlx::query_as("SELECT id,application_id,operation,attempts,scheduled_at FROM service_schedule_runs WHERE status IN ('queued','running') AND next_attempt_at<=now() ORDER BY scheduled_at LIMIT 5").fetch_all(&mut *conn).await?;
        for (job,app,op,attempts,due) in jobs {
            let identity=actor(state,app).await?;
            let outcome=if let Some(id)=identity {
                sqlx::query("UPDATE service_schedule_runs SET status='running',attempts=attempts+1,next_attempt_at=now()+interval '2 minutes' WHERE id=$1").bind(job).execute(&mut *conn).await?;
                control::change(State(state.clone()),id,Path(app),Json(control::Control{operation:if op=="start"{control::Operation::Start}else{control::Operation::Stop}})).await.map(|_|())
            }else{Err(ApiError(StatusCode::FORBIDDEN,"Schedule disabled or its owner no longer has permission."))};
            let retry=outcome.as_ref().is_err_and(|e|e.0==StatusCode::CONFLICT||e.0==StatusCode::SERVICE_UNAVAILABLE) && attempts<4 && due>Utc::now()-chrono::Duration::minutes(10);
            let (status,message)=match outcome {Ok(())=>("succeeded","Scheduled operation completed."),Err(e) if retry=>("queued",e.1),Err(e)=>("failed",e.1)};
            sqlx::query("UPDATE service_schedule_runs SET status=$2,message=$3,next_attempt_at=now()+interval '1 minute',finished_at=CASE WHEN $2='queued' THEN NULL ELSE now() END WHERE id=$1").bind(job).bind(status).bind(message).execute(&mut *conn).await?;
        }
        sqlx::query("DELETE FROM service_schedule_runs WHERE finished_at<now()-interval '30 days'").execute(conn).await?;
        Ok::<(),sqlx::Error>(())
    }.await;
    result.map_err(|_| "Could not process service schedules.".into())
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
            // Honor the same update drain as manual controls/deployments.
            let Some(_activity) = crate::self_update::activity().await else {
                return Ok::<(), String>(());
            };
            let mut conn = state
                .pool
                .acquire()
                .await
                .map_err(|_| "Scheduler database unavailable.".to_owned())?;
            let lock:bool=sqlx::query_scalar("SELECT pg_try_advisory_lock(hashtextextended(current_database()||':'||current_schema()||':ferrix-service-schedules',0))").fetch_one(&mut *conn).await.map_err(|_|"Scheduler lock unavailable.".to_owned())?;
            if !lock {
                return Ok(());
            }
            let result = cycle(&state, &mut conn).await;
            if sqlx::query("SELECT pg_advisory_unlock(hashtextextended(current_database()||':'||current_schema()||':ferrix-service-schedules',0))").execute(&mut *conn).await.is_err(){let _=conn.close().await;}
            result
        };
        tokio::select! {result=work=>{if result.is_err(){tracing::debug!("Scheduled operations unavailable; retrying");}},_=stop.changed()=>return}
        tokio::select! {_=tokio::time::sleep(std::time::Duration::from_secs(15))=>{},_=stop.changed()=>return}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cron_is_timezone_aware_and_strict() {
        let now = DateTime::parse_from_rfc3339("2026-12-07T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        assert_eq!(
            next("0 9 * * *", "Asia/Kuala_Lumpur", now)
                .unwrap()
                .timestamp()
                - now.timestamp(),
            3600
        );
        assert!(next("* * * * * *", "UTC", now).is_err());
        assert!(next("0 8 * * *", "invalid", now).is_err());
    }
}

#[cfg(test)]
mod integration {
    use super::*;
    use crate::deployments::test_support::*;
    use futures_util::FutureExt;
    use std::panic::AssertUnwindSafe;
    #[tokio::test]
    #[ignore = "requires own PostgreSQL; no external messages"]
    async fn schedule_jobs_are_durable_and_revoked_owners_cannot_operate() {
        let f = Fixture::new().await;
        let result=AssertUnwindSafe(async{
   let path=format!("/api/v1/services/{}/schedule",f.service);
   assert_eq!(f.request("POST",&path,json!({"enabled":true,"start_cron":"0 8 * * 1-5","stop_cron":"0 18 * * 1-5","timezone":"Asia/Kuala_Lumpur"})).await.status,StatusCode::NO_CONTENT);
   sqlx::query("UPDATE service_schedules SET next_start_at=now()-interval '1 second' WHERE application_id=$1").bind(f.service).execute(&f.state.pool).await.unwrap();
   let mut conn=f.state.pool.acquire().await.unwrap();cycle(&f.state,&mut conn).await.unwrap();
   let (status,attempts):(String,i32)=sqlx::query_as("SELECT status,attempts FROM service_schedule_runs WHERE application_id=$1").bind(f.service).fetch_one(&mut *conn).await.unwrap();assert_eq!(status,"queued");assert_eq!(attempts,1);
   sqlx::query("UPDATE auth_members SET role='member' WHERE user_id=$1 AND organization_id=$2").bind(f.user).bind(f.org).execute(&mut *conn).await.unwrap();
   sqlx::query("UPDATE service_schedule_runs SET next_attempt_at=now() WHERE application_id=$1").bind(f.service).execute(&mut *conn).await.unwrap();cycle(&f.state,&mut conn).await.unwrap();
   let status:String=sqlx::query_scalar("SELECT status FROM service_schedule_runs WHERE application_id=$1").bind(f.service).fetch_one(&mut *conn).await.unwrap();assert_eq!(status,"failed");
   assert_eq!(f.request("GET",&path,Value::Null).await.status,StatusCode::FORBIDDEN);
   drop(conn);
  }).catch_unwind().await;
        f.finish().await;
        if let Err(e) = result {
            std::panic::resume_unwind(e)
        }
    }
}

#[cfg(test)]
mod docker_integration {
    use super::*;
    use crate::deployments::test_support::*;
    use futures_util::FutureExt;
    use std::{panic::AssertUnwindSafe, time::Duration};
    #[tokio::test]
    #[ignore = "requires own PostgreSQL and Docker; isolated scheduled lifecycle"]
    async fn scheduled_start_and_stop_use_owned_containers() {
        let f = Fixture::new().await;
        let (stop, rx) = tokio::sync::watch::channel(false);
        let scheduler = tokio::spawn(crate::deployments::run_service_schedule_worker(
            f.state.clone(),
            rx.clone(),
        ));
        let worker = tokio::spawn(crate::deployments::run_worker(f.state.clone(), rx));
        let result=AssertUnwindSafe(async{
   assert_eq!(f.request("POST",&format!("/api/v1/services/{}/deploy",f.service),json!({})).await.status,StatusCode::ACCEPTED);
   let mut container=None;for _ in 0..90{container=sqlx::query_scalar::<_,Option<String>>("SELECT active_container_id FROM applications WHERE id=$1").bind(f.service).fetch_one(&f.state.pool).await.unwrap();if container.is_some(){break}tokio::time::sleep(Duration::from_secs(1)).await;}
   let container=container.expect("Service did not deploy");
   assert_eq!(f.request("POST",&format!("/api/v1/services/{}/schedule",f.service),json!({"enabled":true,"start_cron":"0 8 * * 1-5","stop_cron":"0 18 * * 1-5","timezone":"Asia/Kuala_Lumpur"})).await.status,StatusCode::NO_CONTENT);
   for (operation,running) in [("stop",false),("start",true)] {
    let job=Uuid::new_v4();sqlx::query("INSERT INTO service_schedule_runs(id,application_id,operation,scheduled_at) VALUES($1,$2,$3,now())").bind(job).bind(f.service).bind(operation).execute(&f.state.pool).await.unwrap();
    let mut completed=false;for _ in 0..30{let status:String=sqlx::query_scalar("SELECT status FROM service_schedule_runs WHERE id=$1").bind(job).fetch_one(&f.state.pool).await.unwrap();if status=="succeeded"{completed=true;break}assert_ne!(status,"failed");tokio::time::sleep(Duration::from_secs(1)).await;}
    assert!(completed,"Scheduled operation did not complete");let info=f.state.docker.inspect_container(&container,None).await.unwrap();assert_eq!(info.state.and_then(|s|s.running),Some(running));
   }
  }).catch_unwind().await;
        let _ = stop.send(true);
        worker.await.unwrap();
        scheduler.await.unwrap();
        let containers = f
            .state
            .docker
            .list_containers(Some(
                bollard::query_parameters::ListContainersOptionsBuilder::default()
                    .all(true)
                    .filters(&std::collections::HashMap::from([(
                        "label".to_owned(),
                        vec![format!("io.ferrix.application={}", f.service)],
                    )]))
                    .build(),
            ))
            .await
            .unwrap();
        for row in containers {
            if let Some(id) = row.id {
                let _ = f
                    .state
                    .docker
                    .remove_container(
                        &id,
                        Some(
                            bollard::query_parameters::RemoveContainerOptionsBuilder::default()
                                .force(true)
                                .build(),
                        ),
                    )
                    .await;
            }
        }
        f.finish().await;
        if let Err(error) = result {
            std::panic::resume_unwind(error)
        }
    }
}
