use super::*;
use bollard::{
    models::{
        ContainerCreateBody, HostConfig, HostConfigLogConfig, PortBinding, RestartPolicy,
        RestartPolicyNameEnum,
    },
    query_parameters::{
        CreateContainerOptionsBuilder, ListContainersOptionsBuilder, RemoveContainerOptionsBuilder,
    },
};
use sqlx::PgConnection;
use std::{collections::HashMap, time::Duration};
use tokio::sync::watch;

#[derive(sqlx::FromRow)]
pub(super) struct Job {
    pub(super) id: Uuid,
    pub(super) application_id: Uuid,
    pub(super) image: String,
    pub(super) pinned_image_id: Option<String>,
    #[sqlx(default)]
    pub(super) registry_id: Option<Uuid>,
    #[sqlx(default)]
    pub(super) source_upload_id: Option<Uuid>,
    pub(super) source_cipher: Option<Vec<u8>>,
    #[sqlx(default)]
    pub(super) start_stopped: bool,
    pub(super) container_port: i32,
    pub(super) env_cipher: Option<Vec<u8>>,
    pub(super) service_kind: String,
    pub(super) service_cipher: Option<Vec<u8>>,
    pub(super) organization_id: Uuid,
    pub(super) project_id: Uuid,
    pub(super) environment_id: Uuid,
}
fn docker_error() -> ApiError {
    ApiError(
        StatusCode::SERVICE_UNAVAILABLE,
        "Docker is unavailable. Check the connected Docker server.",
    )
}
fn labels_match(labels: Option<&HashMap<String, String>>, app: Uuid) -> bool {
    labels.is_some_and(|l| {
        l.get("io.ferrix.managed").map(String::as_str) == Some("true")
            && l.get("io.ferrix.application") == Some(&app.to_string())
    })
}
pub(super) async fn inspect_owned(
    state: &AppState,
    app: Uuid,
    container: &str,
) -> Result<bollard::models::ContainerInspectResponse, ApiError> {
    let info = tokio::time::timeout(
        Duration::from_secs(5),
        state.docker.inspect_container(container, None),
    )
    .await
    .map_err(|_| docker_error())?
    .map_err(|_| docker_error())?;
    if !labels_match(info.config.as_ref().and_then(|c| c.labels.as_ref()), app) {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Container ownership could not be verified.",
        ));
    }
    Ok(info)
}
pub(super) async fn runtime(state: &AppState, app: &Application) -> Result<Value, ApiError> {
    let Some(container) = &app.active_container_id else {
        return Ok(json!({"state":"not_deployed","host_port":null}));
    };
    match inspect_owned(state, app.id, container).await {
        Ok(info) => {
            let running = info.state.as_ref().and_then(|s| s.running).unwrap_or(false);
            let host_port = info
                .network_settings
                .as_ref()
                .and_then(|network| network.ports.as_ref())
                .into_iter()
                .flat_map(|ports| ports.values())
                .filter_map(|bindings| bindings.as_ref())
                .flatten()
                .filter_map(|binding| binding.host_port.as_deref())
                .find_map(|port| port.parse::<u16>().ok().filter(|port| *port > 0));
            let health = info
                .state
                .as_ref()
                .and_then(|s| s.health.as_ref())
                .and_then(|h| h.status.as_ref())
                .map(ToString::to_string);
            let status = info
                .state
                .and_then(|s| s.status)
                .map(|s| s.to_string())
                .unwrap_or_else(|| "unknown".into());
            Ok(
                json!({"state":status,"health":health,"host_port":if running {host_port}else{None},"container_id":container,"internal_host":format!("ferrix-{}",app.id.simple()),"internal_port":app.container_port}),
            )
        }
        Err(error) if error.0 == StatusCode::CONFLICT => Err(error),
        Err(_) => Ok(json!({"state":"unavailable","host_port":null})),
    }
}
pub(super) async fn phase(conn: &mut PgConnection, job: Uuid, text: &str) -> Result<(), String> {
    let count=sqlx::query("UPDATE deployments SET logs=left(logs || $1 || E'\\n',65536) WHERE id=$2 AND status='running'")
        .bind(text).bind(job).execute(conn).await.map_err(|_|"Could not persist deployment progress.")?.rows_affected();
    if count != 1 {
        return Err("Deployment is no longer running.".into());
    }
    Ok(())
}
pub(super) async fn execute(
    state: &AppState,
    conn: &mut PgConnection,
    job: &Job,
) -> Result<(), String> {
    super::php_templates::ensure_ready(conn,job.application_id).await.map_err(|_| "PHP classroom database is not ready. Ask the lecturer to recover provisioning before deploying.".to_owned())?;
    if !matches!(job.service_kind.as_str(), "application" | "database") {
        return Err("This service type is no longer supported.".into());
    }
    let database_config = if job.service_kind == "database" && job.pinned_image_id.is_none() {
        let config = services::open::<services::DatabaseConfig>(
            state,
            job.application_id,
            job.service_cipher
                .as_deref()
                .ok_or("Missing database configuration.")?,
        )
        .map_err(|_| "Could not read database configuration.")?;
        Some(config)
    } else {
        None
    };
    let image = if let Some(image_id) = &job.pinned_image_id {
        phase(
            conn,
            job.id,
            "Restoring the selected deployment image and configuration…",
        )
        .await?;
        state.docker.inspect_image(image_id).await.map_err(|_| "The original image is no longer available on this Docker server. Rollback cannot continue." )?
    } else if let Some(image_id) = database_config
        .as_ref()
        .and_then(|config| config.image_id.as_deref())
    {
        phase(
            conn,
            job.id,
            "Resolving the configured local database image…",
        )
        .await?;
        state.docker.inspect_image(image_id).await.map_err(|_| "The selected local database image is unavailable. Load the image into Docker and retry.")?
    } else if let Some(reference) = database_config
        .as_ref()
        .and_then(|config| config.registry_image.as_deref())
    {
        phase(
            conn,
            job.id,
            "Pulling the snapshotted patched database image…",
        )
        .await?;
        // Public, digest-pinned image. Never borrow an application's private-registry credentials.
        super::registries::pull(state, job.organization_id, None, reference).await?
    } else if job.source_upload_id.is_some() {
        super::uploads::build_image(state, conn, job).await?
    } else if job.source_cipher.is_some() {
        super::github::build_image(state, conn, job).await?
    } else {
        phase(conn, job.id, "Pulling Docker image…").await?;
        super::registries::pull(state, job.organization_id, job.registry_id, &job.image).await?
    };
    let image_id = image
        .id
        .clone()
        .ok_or("Pulled image has no immutable ID.")?;
    sqlx::query("UPDATE deployments SET image_id=$1 WHERE id=$2 AND status='running'")
        .bind(&image_id)
        .bind(job.id)
        .execute(&mut *conn)
        .await
        .map_err(|_| "Could not persist image ID.")?;
    super::image_scan::scan(state, conn, job, &image_id, &image).await?;
    phase(conn, job.id, "Creating an isolated container…").await?;
    let env = decrypt(state, job.application_id, job.env_cipher.as_deref())
        .map_err(|_| "Could not decrypt environment variables. Check the Ferrix auth key.")?;
    let port_key = format!("{}/tcp", job.container_port);
    let labels = HashMap::from([
        ("io.ferrix.managed".into(), "true".into()),
        ("io.ferrix.scan".into(), "none".into()),
        (
            "io.ferrix.application".into(),
            job.application_id.to_string(),
        ),
        ("io.ferrix.deployment".into(), job.id.to_string()),
        (
            "io.ferrix.organization".into(),
            job.organization_id.to_string(),
        ),
        ("io.ferrix.project".into(), job.project_id.to_string()),
        (
            "io.ferrix.environment".into(),
            job.environment_id.to_string(),
        ),
    ]);
    let mut config = ContainerCreateBody {
        image: Some(image_id),
        env: Some(env),
        labels: Some(labels),
        exposed_ports: Some(vec![port_key.clone()]),
        host_config: Some(HostConfig {
            port_bindings: Some(HashMap::from([(
                port_key.clone(),
                Some(vec![PortBinding {
                    host_ip: Some("127.0.0.1".into()),
                    host_port: Some("0".into()),
                }]),
            )])),
            memory: Some(512 * 1024 * 1024),
            nano_cpus: Some(1_000_000_000),
            pids_limit: Some(256),
            security_opt: Some(vec!["no-new-privileges:true".into()]),
            restart_policy: Some(RestartPolicy {
                name: Some(RestartPolicyNameEnum::UNLESS_STOPPED),
                maximum_retry_count: None,
            }),
            log_config: Some(HostConfigLogConfig {
                typ: Some("json-file".into()),
                config: Some(HashMap::from([
                    ("max-size".into(), "10m".into()),
                    ("max-file".into(), "3".into()),
                ])),
            }),
            ..Default::default()
        }),
        ..Default::default()
    };
    if job.start_stopped {
        config
            .host_config
            .as_mut()
            .ok_or("Missing host configuration.")?
            .restart_policy = Some(RestartPolicy {
            name: Some(RestartPolicyNameEnum::NO),
            maximum_retry_count: None,
        });
    }
    super::services::database::attach_network(state, job, &mut config).await?;
    let runtime = if job.service_kind == "application" {
        super::application_runtime::configure(state, job, &mut config, &image).await?
    } else {
        super::application_runtime::RuntimeConfig::default()
    };
    if job.service_kind == "application" && !runtime.worker_mode {
        crate::gateway::attach(state, &mut config).await?;
    }
    if job.service_kind == "database" {
        super::services::database::configure(state, job, &mut config).await?;
    }
    let _lineage = if job.service_kind == "application" && !job.start_stopped && runtime.exclusive()
    {
        Some(super::application_runtime::lineage_guard(state, job.application_id).await?)
    } else {
        None
    };
    let previous_exclusive:bool=sqlx::query_scalar("SELECT COALESCE((SELECT d.worker_mode FROM applications a JOIN deployments d ON d.id=a.active_deployment_id WHERE a.id=$1),false)").bind(job.application_id).fetch_one(&mut *conn).await.map_err(|_|"Could not inspect previous runtime mode.")?;
    if job.service_kind == "database" || runtime.exclusive() || previous_exclusive {
        phase(
            conn,
            job.id,
            "Stopping the previous instance before starting its replacement…",
        )
        .await?;
        super::services::replacement::stop_previous(state, conn, job).await?;
    }
    if !job.start_stopped {
        super::application_runtime::ensure_single_writer(state, job.application_id, &runtime, conn)
            .await?;
    }
    let name = format!("ferrix-{}-{}", job.application_id.simple(), job.id.simple());
    let created = state
        .docker
        .create_container(
            Some(CreateContainerOptionsBuilder::default().name(&name).build()),
            config,
        )
        .await
        .map_err(
            |_| "Could not create the container. Check Docker resources and image configuration.",
        )?;
    sqlx::query("UPDATE deployments SET container_id=$1 WHERE id=$2 AND status='running'")
        .bind(&created.id)
        .bind(job.id)
        .execute(&mut *conn)
        .await
        .map_err(|_| "Could not persist container ID.")?;
    if !job.start_stopped {
        super::application_runtime::ensure_single_writer(state, job.application_id, &runtime, conn)
            .await?;
    }
    if !job.start_stopped {
        phase(conn, job.id, "Starting container…").await?;
        state
        .docker
        .start_container(&created.id, None)
        .await
        .map_err(
            |_| "Could not start the container. Inspect the image entrypoint and Docker resources.",
        )?;
    }
    let host_port = if job.start_stopped {
        None
    } else {
        phase(
            conn,
            job.id,
            &format!(
                "Waiting for {} readiness ({} second limit)…",
                runtime.readiness.mode, runtime.readiness.timeout_seconds
            ),
        )
        .await?;
        super::readiness::wait(
            state,
            job.application_id,
            &created.id,
            &port_key,
            &runtime.readiness,
            job.service_kind == "application" && !runtime.worker_mode,
        )
        .await?
    };
    phase(
        conn,
        job.id,
        if job.start_stopped {
            "Container prepared and kept stopped for restore."
        } else {
            "Container is running. Activating deployment…"
        },
    )
    .await?;
    // Commit the active pointer and success together. Cleanup only happens after this transaction.
    let mut tx = conn
        .begin()
        .await
        .map_err(|_| "Could not begin deployment activation.")?;
    let count=sqlx::query("UPDATE deployments SET status='succeeded',restore_container_id=NULL,finished_at=now(),logs=logs || E'Container activated successfully.\\n' WHERE id=$1 AND status='running'")
        .bind(job.id).execute(&mut *tx).await.map_err(|_|"Could not persist deployment success.")?.rows_affected();
    if count != 1 {
        return Err("Deployment was interrupted before activation.".into());
    }
    sqlx::query("UPDATE applications SET active_container_id=$1,active_deployment_id=$2,host_port=$3 WHERE id=$4")
        .bind(&created.id).bind(job.id).bind(host_port).bind(job.application_id).execute(&mut *tx).await.map_err(|_|"Could not activate deployment.")?;
    tx.commit().await.map_err(
        |_| "Could not confirm deployment activation. Recovery will reconcile its state.",
    )?;
    Ok(())
}
use sqlx::Connection;
// Only containers with matching Ferrix labels AND an existing terminal deployment in this database
// are eligible for cleanup. Other users' containers and the application's active container stay intact.
async fn cleanup(state: &AppState, conn: &mut PgConnection) -> Result<(), String> {
    super::image_scan::reap(state, conn).await?;
    let options = ListContainersOptionsBuilder::default()
        .all(true)
        .filters(&HashMap::from([(
            "label".to_owned(),
            vec!["io.ferrix.managed=true".to_owned()],
        )]))
        .build();
    let containers = tokio::time::timeout(
        Duration::from_secs(5),
        state.docker.list_containers(Some(options)),
    )
    .await
    .map_err(|_| "Docker cleanup timed out.")?
    .map_err(|_| "Docker cleanup unavailable.")?;
    for container in containers {
        let Some(labels) = container.labels else {
            continue;
        };
        let Some(deployment) = labels
            .get("io.ferrix.deployment")
            .and_then(|s| Uuid::parse_str(s).ok())
        else {
            continue;
        };
        let Some(app) = labels
            .get("io.ferrix.application")
            .and_then(|s| Uuid::parse_str(s).ok())
        else {
            continue;
        };
        let Some(container_id) = container.id else {
            continue;
        };
        let removable:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM deployments d JOIN applications a ON a.id=d.application_id WHERE d.id=$1 AND a.id=$2 AND a.service_kind IN ('application','database') AND d.status IN ('succeeded','failed') AND a.active_container_id IS DISTINCT FROM $3)")
            .bind(deployment).bind(app).bind(&container_id).fetch_one(&mut *conn).await.map_err(|_|"Could not verify cleanup ownership.")?;
        if removable && labels_match(Some(&labels), app) {
            let stopped = tokio::time::timeout(
                Duration::from_secs(65),
                state.docker.stop_container(&container_id, None),
            )
            .await;
            match stopped {
                Ok(Ok(()))
                | Ok(Err(bollard::errors::Error::DockerResponseServerError {
                    status_code: 304 | 404,
                    ..
                })) => {}
                _ => {
                    return Err(
                        "Could not gracefully stop the retired container. Cleanup will retry."
                            .into(),
                    );
                }
            }
            // Capture the final bounded log tail before a previous deployment's container disappears.
            let _ = super::observability::history::capture_retired_logs(
                state,
                app,
                Some(deployment),
                &container_id,
            )
            .await;
            let removed = tokio::time::timeout(
                Duration::from_secs(10),
                state.docker.remove_container(
                    &container_id,
                    Some(
                        RemoveContainerOptionsBuilder::default()
                            .force(true)
                            .v(false)
                            .build(),
                    ),
                ),
            )
            .await;
            match removed {
                Ok(Ok(()))
                | Ok(Err(bollard::errors::Error::DockerResponseServerError {
                    status_code: 404,
                    ..
                })) => {}
                _ => return Err(
                    "Could not clean the previous candidate safely. Database recovery will retry."
                        .into(),
                ),
            }
        }
    }
    Ok(())
}
pub(super) async fn authorized(conn: &mut PgConnection, job: &Job) -> Result<bool, String> {
    sqlx::query_scalar("SELECT EXISTS(
        SELECT 1 FROM deployments d LEFT JOIN auth_users u ON u.id=d.requested_by
        LEFT JOIN auth_members m ON m.user_id=u.id AND m.organization_id=$2
        WHERE d.id=$1 AND CASE
          WHEN d.scan_override_of IS NOT NULL THEN
            NOT auth_user_banned(u.banned,u.ban_expires_at) AND
            CASE WHEN d.platform_scan_organization_id IS NOT NULL
              THEN d.platform_scan_organization_id=$2 AND u.system_role='admin'
              ELSE m.role IN ('owner','admin') END
          ELSE d.requested_by IS NULL OR (NOT auth_user_banned(u.banned,u.ban_expires_at) AND
            ((d.service_kind='application' AND ferrix_service_permission(u.id,$2,d.application_id) IN ('manager','developer'))
             OR (d.service_kind='database' AND m.role IN ('owner','admin'))))
        END)")
        .bind(job.id).bind(job.organization_id).fetch_one(conn).await.map_err(|_|"Could not verify deployment authorization.".into())
}

async fn cycle(
    state: &AppState,
    conn: &mut PgConnection,
    shutdown: &mut watch::Receiver<bool>,
    rescan_turn: bool,
) -> Result<bool, String> {
    // The exclusive session lock guarantees that no other live worker owns these running jobs.
    sqlx::query("UPDATE deployments SET scan_status=CASE WHEN scan_status IN ('pending','running') THEN 'error' ELSE scan_status END,scan_error=CASE WHEN scan_status IN ('pending','running') THEN 'Scan interrupted by worker restart.' ELSE scan_error END,status='failed',finished_at=now(),logs=logs || E'Deployment interrupted by worker restart. Redeploy to try again.\\n' WHERE status='running'")
        .execute(&mut *conn).await.map_err(|_|"Could not recover interrupted deployments.")?;
    if super::project_bundles::cycle(state, conn, shutdown).await? {
        return Ok(true);
    }
    cleanup(state, conn).await?;
    super::services::replacement::restore_pending(state, conn).await?;
    // Bound waiting under sustained deployment load, without delaying recovery.
    if rescan_turn && super::rescans::cycle(state, conn, shutdown).await? {
        return Ok(true);
    }
    if super::backups::cycle(state, conn, shutdown).await? {
        return Ok(true);
    }
    super::github::previews::cycle(state, conn).await?;
    super::github::dispatch(state, conn).await?;
    let job=sqlx::query_as::<_,Job>("WITH next AS (SELECT id FROM deployments WHERE status='queued' AND NOT EXISTS(SELECT 1 FROM container_job_runs c WHERE c.application_id=deployments.application_id AND c.status='running') ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1), claimed AS (UPDATE deployments d SET status='running',started_at=now() FROM next WHERE d.id=next.id RETURNING d.*) SELECT d.id,d.application_id,d.image,d.pinned_image_id,d.registry_id,d.source_cipher,d.source_upload_id,d.start_stopped,d.container_port,COALESCE(d.resolved_env_cipher,d.env_cipher) AS env_cipher,d.service_kind,d.service_cipher,p.organization_id,p.id AS project_id,e.id AS environment_id FROM claimed d JOIN applications a ON a.id=d.application_id JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id")
        .fetch_optional(&mut *conn).await.map_err(|_|"Could not claim queued deployment.")?;
    if let Some(job) = job {
        let authorized = authorized(conn, &job).await?;
        let result = if authorized {
            tokio::select! {
                result=tokio::time::timeout(Duration::from_secs(1200),execute(state,conn,&job))=>result.unwrap_or_else(|_|Err("Deployment timed out. Deployments have a twenty-minute limit including image scanning and readiness. The previous deployment is preserved.".into())),
                _=shutdown.changed()=>Err("Deployment interrupted during server shutdown. Redeploy to try again.".into()),
            }
        } else {
            Err("The requesting user no longer has permission to deploy this application.".into())
        };
        if let Err(error) = result {
            sqlx::query("UPDATE deployments SET scan_status=CASE WHEN scan_status IN ('pending','running') THEN 'error' ELSE scan_status END,scan_error=CASE WHEN scan_status IN ('pending','running') THEN 'Scan interrupted or deployment failed before scanning completed.' ELSE scan_error END,status='failed',finished_at=now(),logs=left(logs || $1 || E'\\n',65536) WHERE id=$2 AND status='running'")
                .bind(error).bind(job.id).execute(&mut *conn).await.map_err(|_|"Could not record deployment failure.")?;
        }
        cleanup(state, conn).await?;
        super::services::replacement::restore_pending(state, conn).await?;
        Ok(true)
    } else {
        cleanup(state, conn).await?;
        // Start at most one integrity check after giving ready deployments first choice.
        if super::backups::verify_next(state, conn, shutdown).await? {
            return Ok(true);
        }
        if rescan_turn {
            return Ok(false);
        }
        super::rescans::cycle(state, conn, shutdown).await
    }
}
pub async fn run_worker(state: AppState, mut shutdown: watch::Receiver<bool>) {
    let mut busy_cycles = 0;
    loop {
        if *shutdown.borrow() {
            return;
        }
        let Some(activity) = crate::self_update::activity().await else {
            tokio::select! {_=tokio::time::sleep(Duration::from_secs(2))=>{},_=shutdown.changed()=>{return;}}
            continue;
        };
        let result=async {
            let mut conn=state.pool.acquire().await.map_err(|_|"Deployment worker could not connect to PostgreSQL.")?;
            // Schema-specific key also isolates integration tests from development workers.
            let locked:bool=sqlx::query_scalar("SELECT pg_try_advisory_lock(hashtextextended(current_database() || ':' || current_schema() || ':ferrix-deploy',0))")
                .fetch_one(&mut *conn).await.map_err(|_|"Could not acquire deployment worker lock.")?;
            if !locked {return Ok::<_,String>(false);}
            let rescan_turn = busy_cycles >= 5;
            let result=cycle(&state,&mut conn,&mut shutdown,rescan_turn).await;
            busy_cycles = if !rescan_turn && matches!(result, Ok(true)) { busy_cycles+1 } else { 0 };
            // Never return a locked session to the pool if unlock fails.
            if sqlx::query("SELECT pg_advisory_unlock(hashtextextended(current_database() || ':' || current_schema() || ':ferrix-deploy',0))").execute(&mut *conn).await.is_err() || result.is_err() {
                let _=conn.close().await;
            }
            result
        }.await;
        drop(activity);
        if let Err(error) = &result {
            tracing::warn!(%error,"Deployment worker retrying");
        }
        if *shutdown.borrow() {
            return;
        }
        if matches!(result, Ok(true)) {
            continue;
        }
        tokio::select! {_=tokio::time::sleep(Duration::from_secs(2))=>{},_=shutdown.changed()=>{return;}}
    }
}
