//! Scan a passive exported image in an isolated helper, without Docker socket or host binds.
use super::*;
use crate::auth::scan_policy::ScanPolicy;
use bollard::{
    exec::{CreateExecOptions, StartExecResults},
    models::{ContainerCreateBody, HostConfig, Mount, MountTypeEnum, VolumeCreateRequest},
    query_parameters::{
        CreateContainerOptionsBuilder, CreateImageOptionsBuilder,
        DownloadFromContainerOptionsBuilder, ListContainersOptionsBuilder,
        RemoveContainerOptionsBuilder,
    },
};
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use std::{
    collections::{BTreeMap, HashMap},
    time::Duration,
};
use tokio::io::AsyncWriteExt;
/// Non-secret identifiers needed by the scanner backend.
pub struct ScanRequest {
    pub id: Uuid,
    pub application_id: Uuid,
    pub image_id: String,
}
/// An application-state dependency. Production always constructs DockerImageScanner;
/// test fixtures can supply deterministic reports without changing enforcement.
pub trait ImageScanner: Send + Sync {
    fn inspect<'a>(
        &'a self,
        state: &'a AppState,
        request: &'a ScanRequest,
    ) -> futures_util::future::BoxFuture<'a, Result<Value, String>>;
}
pub struct DockerImageScanner;
impl ImageScanner for DockerImageScanner {
    fn inspect<'a>(
        &'a self,
        state: &'a AppState,
        request: &'a ScanRequest,
    ) -> futures_util::future::BoxFuture<'a, Result<Value, String>> {
        Box::pin(async move {
            execute(
                state,
                request,
                &request.image_id,
                &format!("ferrix-scan-{}", request.id.simple()),
                &work(request.id),
            )
            .await
        })
    }
}
const SCANNER: &str =
    "aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36";
const MAX_IMAGE: usize = 2 * 1024 * 1024 * 1024;
const DISPLAY_LIMIT: usize = 200;
const MAX_REPORT: usize = 32 * 1024 * 1024;
fn failure() -> String {
    "Image scan could not finish. Check Docker resources, scanner database connectivity and retry. The previous deployment is preserved.".into()
}
fn text(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control())
        .take(180)
        .collect()
}
pub(super) fn report(
    exceptions: &scan_override::Exceptions,
    policy: ScanPolicy,
    value: Value,
    image: &str,
    inspected: Option<&bollard::models::ImageInspect>,
) -> Result<(Value, Value, bool), String> {
    // Docker's containerd store can identify an OCI index while Trivy identifies
    // its selected platform config. In that case verify layer digests, platform
    // and runtime config against the immutable image inspected by Docker.
    let index_match = inspected.is_some_and(|info| {
        let Some(layers) = info.root_fs.as_ref().and_then(|root| root.layers.as_ref()) else {
            return false;
        };
        let Some(config) = info
            .config
            .as_ref()
            .and_then(|c| serde_json::to_value(c).ok())
        else {
            return false;
        };
        let actual = &value["Metadata"]["ImageConfig"]["config"];
        let arrays_match = ["Env", "Cmd", "Entrypoint"].iter().all(|name| {
            actual[name]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default()
                == config[name]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or_default()
        });
        let strings_match = ["User", "WorkingDir", "StopSignal"]
            .iter()
            .all(|name| actual[name].as_str().unwrap_or("") == config[name].as_str().unwrap_or(""));
        let valid_config_id = value["Metadata"]["ImageID"].as_str().is_some_and(|id| {
            id.strip_prefix("sha256:")
                .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        });
        valid_config_id
            && info.id.as_deref() == Some(image)
            && value["Metadata"]["DiffIDs"] == json!(layers)
            && value["Metadata"]["ImageConfig"]["architecture"].as_str()
                == info.architecture.as_deref()
            && value["Metadata"]["ImageConfig"]["os"].as_str() == info.os.as_deref()
            && arrays_match
            && strings_match
    });
    if value["SchemaVersion"] != 2
        || value["ArtifactType"] != "container_image"
        || (value["Metadata"]["ImageID"] != image && !index_match)
    {
        return Err("Scanner report did not match the deployed image.".into());
    }
    let results = match value.get("Results") {
        None | Some(Value::Null) => &[][..],
        Some(Value::Array(results)) => results.as_slice(),
        _ => return Err(failure()),
    };
    let inventory_detected = results.iter().any(|result| {
        result
            .get("Type")
            .and_then(Value::as_str)
            .is_some_and(|kind| !kind.is_empty())
            || result
                .get("Vulnerabilities")
                .and_then(Value::as_array)
                .is_some_and(|issues| !issues.is_empty())
    });
    let mut counts = BTreeMap::<&str, usize>::new();
    // Keep at most a page per severity and blocking state. A later blocker
    // must still outrank earlier, non-blocking rows in truncated reports.
    let mut retained = [[0usize; 5]; 2];
    let mut findings = Vec::new();
    let mut excepted = 0usize;
    let mut blocking = 0usize;
    let mut fixable = 0usize;
    let mut unfixed_high = 0usize;
    let mut total = 0usize;
    for result in results {
        let issues = match result.get("Vulnerabilities") {
            None | Some(Value::Null) => continue,
            Some(v) => v.as_array().ok_or_else(failure)?,
        };
        for issue in issues {
            let severity = issue["Severity"].as_str().ok_or_else(failure)?;
            let rank = match severity {
                "CRITICAL" => 0,
                "HIGH" => 1,
                "MEDIUM" => 2,
                "LOW" => 3,
                "UNKNOWN" => 4,
                _ => return Err(failure()),
            };
            let fixed = text(issue, "FixedVersion");
            let important = matches!(severity, "HIGH" | "CRITICAL");
            *counts.entry(severity).or_default() += 1;
            total += 1;
            if total > 10000 {
                return Err("Scanner finding count exceeds its safety limit.".into());
            }
            if important {
                if fixed.is_empty() {
                    unfixed_high += 1;
                } else {
                    fixable += 1;
                }
            }
            let mut blocks = !fixed.is_empty() && policy.blocks_fixed(severity);
            // Only unconditionally non-blocking rows may skip identity checks.
            if !blocks && retained[0][rank] == DISPLAY_LIMIT {
                continue;
            }
            let mut finding = json!({"severity":severity,"package":text(issue,"PkgName"),"id":text(issue,"VulnerabilityID"),"installed":text(issue,"InstalledVersion"),"fixed":fixed});
            // Never approve a match based on a shortened or sanitized identity.
            if blocks
                && [
                    ("id", "VulnerabilityID"),
                    ("package", "PkgName"),
                    ("installed", "InstalledVersion"),
                    ("fixed", "FixedVersion"),
                ]
                .iter()
                .any(|(field, raw)| finding[*field] != issue[*raw] || finding[*field] == "")
            {
                finding["incomplete"] = json!(true);
            }
            if blocks && let Some(reason) = exceptions.exception(&finding) {
                blocks = false;
                excepted += 1;
                finding["exception"] = json!(reason);
            }
            finding["blocking"] = json!(blocks);
            if blocks {
                blocking += 1;
            }
            let kept = &mut retained[usize::from(blocks)][rank];
            if *kept == DISPLAY_LIMIT {
                continue;
            }
            *kept += 1;
            findings.push((!blocks, rank, finding));
        }
    }
    // Small reports preserve severity ordering even when some rows have exceptions.
    findings.sort_by_key(|(nonblocking, rank, _)| (total > DISPLAY_LIMIT && *nonblocking, *rank));
    let findings: Vec<_> = findings
        .into_iter()
        .take(DISPLAY_LIMIT)
        .map(|(_, _, row)| row)
        .collect();
    let summary = json!({"exception_count":excepted,"override_of":exceptions.source(),"scan_policy":policy,"blocking_count":blocking,"image_id":image,"scanner":"Trivy 0.77.0","inventory_detected":inventory_detected,"config_id":value["Metadata"]["ImageID"],"counts":counts,"total":total,"fixable_high_critical":fixable,"unfixed_high_critical":unfixed_high,"shown":findings.len()});
    Ok((summary, Value::Array(findings), blocking > 0))
}
async fn command(state: &AppState, container: &str, args: Vec<&str>) -> Result<(), String> {
    let exec = state
        .docker
        .create_exec(
            container,
            CreateExecOptions {
                attach_stdout: Some(true),
                attach_stderr: Some(true),
                cmd: Some(args),
                ..Default::default()
            },
        )
        .await
        .map_err(|_| failure())?;
    let StartExecResults::Attached { mut output, .. } = state
        .docker
        .start_exec(&exec.id, None)
        .await
        .map_err(|_| failure())?
    else {
        return Err(failure());
    };
    while let Some(line) = output.next().await {
        line.map_err(|_| failure())?;
    }
    if state
        .docker
        .inspect_exec(&exec.id)
        .await
        .map_err(|_| failure())?
        .exit_code
        != Some(0)
    {
        return Err(failure());
    }
    Ok(())
}
async fn export(state: &AppState, helper: &str, image: &str) -> Result<(), String> {
    let exec = state
        .docker
        .create_exec(
            helper,
            CreateExecOptions {
                attach_stdin: Some(true),
                attach_stdout: Some(true),
                attach_stderr: Some(true),
                cmd: Some(vec!["sh", "-c", "cat > /work/image.tar"]),
                ..Default::default()
            },
        )
        .await
        .map_err(|_| failure())?;
    let StartExecResults::Attached {
        mut output,
        mut input,
    } = state
        .docker
        .start_exec(&exec.id, None)
        .await
        .map_err(|_| failure())?
    else {
        return Err(failure());
    };
    let mut stream = state.docker.export_image(image);
    let mut size = 0usize;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| failure())?;
        size = size.checked_add(chunk.len()).ok_or_else(failure)?;
        if size > MAX_IMAGE {
            return Err(
                "Image scan export exceeds the 2 GiB limit. Use a smaller runtime image.".into(),
            );
        }
        input.write_all(&chunk).await.map_err(|_| failure())?;
    }
    input.shutdown().await.map_err(|_| failure())?;
    drop(input);
    while let Some(line) = output.next().await {
        line.map_err(|_| failure())?;
    }
    if state
        .docker
        .inspect_exec(&exec.id)
        .await
        .map_err(|_| failure())?
        .exit_code
        != Some(0)
    {
        return Err(failure());
    }
    Ok(())
}
async fn output(state: &AppState, helper: &str) -> Result<Value, String> {
    let mut stream = state.docker.download_from_container(
        helper,
        Some(
            DownloadFromContainerOptionsBuilder::default()
                .path("/work/report.json")
                .build(),
        ),
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| failure())?;
        if bytes.len() + chunk.len() > MAX_REPORT {
            return Err("Scanner report exceeds its safety limit.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    tokio::task::spawn_blocking(move || parse_archive(&bytes))
        .await
        .map_err(|_| failure())?
}

fn parse_archive(bytes: &[u8]) -> Result<Value, String> {
    let mut archive = tar::Archive::new(bytes);
    let mut entries = archive.entries().map_err(|_| failure())?;
    let entry = entries.next().ok_or_else(failure)?.map_err(|_| failure())?;
    if !entry.header().entry_type().is_file()
        || entry.path().map_err(|_| failure())?.as_ref() != std::path::Path::new("report.json")
    {
        return Err(failure());
    }
    // Parse the validated regular file directly from the bounded Docker response.
    let offset = usize::try_from(entry.raw_file_position()).map_err(|_| failure())?;
    let size = usize::try_from(entry.size()).map_err(|_| failure())?;
    let end = offset.checked_add(size).ok_or_else(failure)?;
    let json = bytes.get(offset..end).ok_or_else(failure)?;
    serde_json::from_slice(json).map_err(|_| failure())
}
fn work(job: Uuid) -> String {
    format!("ferrix-scan-work-{}", job.simple())
}
async fn remove(
    state: &AppState,
    container: &str,
    volume: &str,
    job: Uuid,
    app: Uuid,
) -> Result<(), String> {
    let owned = |labels: Option<&HashMap<String, String>>, role: &str| {
        labels.is_some_and(|l| {
            l.get("io.ferrix.managed").map(String::as_str) == Some("true")
                && l.get("io.ferrix.scan").map(String::as_str) == Some(role)
                && l.get("io.ferrix.deployment") == Some(&job.to_string())
                && l.get("io.ferrix.application") == Some(&app.to_string())
        })
    };
    match state.docker.inspect_container(container, None).await {
        Ok(info) => {
            if info.name.as_deref() != Some(format!("/ferrix-scan-{}", job.simple()).as_str())
                || !owned(
                    info.config.as_ref().and_then(|c| c.labels.as_ref()),
                    "helper",
                )
            {
                return Err("Scanner cleanup ownership could not be verified.".into());
            }
            let id = info.id.ok_or_else(failure)?;
            match state
                .docker
                .remove_container(
                    &id,
                    Some(
                        RemoveContainerOptionsBuilder::default()
                            .force(true)
                            .v(false)
                            .build(),
                    ),
                )
                .await
            {
                Ok(())
                | Err(bollard::errors::Error::DockerResponseServerError {
                    status_code: 404, ..
                }) => {}
                _ => return Err(failure()),
            }
        }
        Err(bollard::errors::Error::DockerResponseServerError {
            status_code: 404, ..
        }) => {}
        _ => return Err(failure()),
    }
    match state.docker.inspect_volume(volume).await {
        Ok(info) => {
            if !owned(Some(&info.labels), "work") {
                return Err("Scanner volume cleanup ownership could not be verified.".into());
            }
            state
                .docker
                .remove_volume(
                    volume,
                    None::<bollard::query_parameters::RemoveVolumeOptions>,
                )
                .await
                .map_err(|_| failure())?;
        }
        Err(bollard::errors::Error::DockerResponseServerError {
            status_code: 404, ..
        }) => {}
        _ => return Err(failure()),
    }
    Ok(())
}

fn scanner_cache(state: &AppState) -> String {
    format!(
        "ferrix-scan-cache-{}",
        &hex::encode(Sha256::digest(state.auth.origin.as_bytes()))[..16]
    )
}

async fn execute(
    state: &AppState,
    job: &ScanRequest,
    image: &str,
    helper: &str,
    volume: &str,
) -> Result<Value, String> {
    if state.docker.inspect_image(SCANNER).await.is_err() {
        let mut pull = state.docker.create_image(
            Some(
                CreateImageOptionsBuilder::default()
                    .from_image(SCANNER)
                    .build(),
            ),
            None,
            None,
        );
        while let Some(event) = pull.next().await {
            let event = event.map_err(|_| failure())?;
            if event.error_detail.is_some() {
                return Err(failure());
            }
        }
    }
    let cache = scanner_cache(state);
    for (name, role) in [(volume, "work"), (cache.as_str(), "cache")] {
        let mut labels = HashMap::from([
            ("io.ferrix.managed".into(), "true".into()),
            ("io.ferrix.scan".into(), role.into()),
        ]);
        if role == "work" {
            labels.insert(
                "io.ferrix.application".into(),
                job.application_id.to_string(),
            );
            labels.insert("io.ferrix.deployment".into(), job.id.to_string());
        }
        let existing = state
            .docker
            .create_volume(VolumeCreateRequest {
                name: Some(name.into()),
                labels: Some(labels.clone()),
                ..Default::default()
            })
            .await
            .map_err(|_| failure())?;
        if !labels
            .iter()
            .all(|(k, val)| existing.labels.get(k) == Some(val))
        {
            return Err("Scanner volume ownership could not be verified.".into());
        }
    }
    state
        .docker
        .create_container(
            Some(
                CreateContainerOptionsBuilder::default()
                    .name(helper)
                    .build(),
            ),
            ContainerCreateBody {
                image: Some(SCANNER.into()),
                entrypoint: Some(vec!["/bin/sh".into(), "-c".into()]),
                cmd: Some(vec!["sleep 900".into()]),
                stop_timeout: Some(1),
                env: Some(vec!["TMPDIR=/work/tmp".into()]),
                labels: Some(HashMap::from([
                    ("io.ferrix.managed".into(), "true".into()),
                    ("io.ferrix.scan".into(), "helper".into()),
                    (
                        "io.ferrix.application".into(),
                        job.application_id.to_string(),
                    ),
                    ("io.ferrix.deployment".into(), job.id.to_string()),
                ])),
                host_config: Some(HostConfig {
                    init: Some(true),
                    readonly_rootfs: Some(true),
                    memory: Some(512 * 1024 * 1024),
                    nano_cpus: Some(1_000_000_000),
                    pids_limit: Some(128),
                    cap_drop: Some(vec!["ALL".into()]),
                    security_opt: Some(vec!["no-new-privileges:true".into()]),
                    tmpfs: Some(HashMap::from([(
                        "/tmp".into(),
                        "rw,nosuid,nodev,noexec,size=67108864,mode=1777".into(),
                    )])),
                    mounts: Some(vec![
                        Mount {
                            source: Some(volume.into()),
                            target: Some("/work".into()),
                            typ: Some(MountTypeEnum::VOLUME),
                            ..Default::default()
                        },
                        Mount {
                            source: Some(cache),
                            target: Some("/cache".into()),
                            typ: Some(MountTypeEnum::VOLUME),
                            ..Default::default()
                        },
                    ]),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .await
        .map_err(|_| failure())?;
    state
        .docker
        .start_container(
            helper,
            None::<bollard::query_parameters::StartContainerOptions>,
        )
        .await
        .map_err(|_| failure())?;
    command(state, helper, vec!["mkdir", "-p", "/work/tmp"]).await?;
    export(state, helper, image).await?;
    command(
        state,
        helper,
        vec![
            "trivy",
            "image",
            "--input",
            "/work/image.tar",
            "--scanners",
            "vuln",
            "--cache-dir",
            "/cache",
            "--cache-backend",
            "memory",
            "--format",
            "json",
            "--output",
            "/work/report.json",
            "--timeout",
            "4m",
            "--quiet",
        ],
    )
    .await?;
    output(state, helper).await
}
pub(super) async fn inspect(
    state: &AppState,
    id: Uuid,
    application_id: Uuid,
    image: &str,
) -> Result<Value, String> {
    let helper = format!("ferrix-scan-{}", id.simple());
    let volume = work(id);
    let request = ScanRequest {
        id,
        application_id,
        image_id: image.to_owned(),
    };
    let result = tokio::time::timeout(
        Duration::from_secs(300),
        state.image_scanner.inspect(state, &request),
    )
    .await
    .map_err(|_| failure())
    .and_then(|r| r);
    // On ordinary errors, clean up immediately. Worker recovery handles cancellation/crash.
    let cleanup = tokio::time::timeout(
        Duration::from_secs(15),
        remove(state, &helper, &volume, id, application_id),
    )
    .await;
    if !matches!(cleanup, Ok(Ok(()))) {
        return Err("Scanner cleanup is pending. Retry after Docker recovery; previous deployment is preserved.".into());
    }
    result
}
pub(super) async fn scan(
    state: &AppState,
    conn: &mut PgConnection,
    job: &worker::Job,
    image: &str,
    inspected: &bollard::models::ImageInspect,
) -> Result<(), String> {
    worker::phase(conn, job.id, "Scanning immutable image before activation…").await?;
    // Read once at scan start. Never reinterpret a historical scan using today's policy.
    let policy: ScanPolicy =
        sqlx::query_scalar("SELECT scan_policy FROM auth_organizations WHERE id=$1")
            .bind(job.organization_id)
            .fetch_one(&mut *conn)
            .await
            .map_err(|_| failure())?;
    sqlx::query("UPDATE deployments SET scan_status='running',scan_started_at=now() WHERE id=$1 AND status='running'").bind(job.id).execute(&mut *conn).await.map_err(|_|failure())?;
    let result = inspect(state, job.id, job.application_id, image).await;
    let result = match result {
        Ok(value) => scan_override::resolve(conn, job, image)
            .await
            .and_then(|exceptions| report(&exceptions, policy, value, image, Some(inspected))),
        Err(error) => Err(error),
    };
    match result {
        Ok((summary, findings, blocked)) => {
            let excepted = summary["exception_count"].as_u64().unwrap_or(0);
            sqlx::query("UPDATE deployments SET scan_status=$2,scan_summary=$3,scan_report=$4,scan_finished_at=now(),scan_error=NULL WHERE id=$1 AND status='running'").bind(job.id).bind(if blocked{"blocked"}else{"passed"}).bind(summary).bind(findings).execute(&mut *conn).await.map_err(|_|failure())?;
            if blocked {
                Err(format!(
                    "Image scan blocked this deployment: fixable {} vulnerabilities found. Review Image scan in Deployment History. The previous deployment is preserved.",
                    policy.threshold()
                ))
            } else {
                worker::phase(
                    conn,
                    job.id,
                    &format!(
                        "Image scan passed: no remaining fixable {} blockers. Exceptions applied: {excepted}.",
                        policy.threshold()
                    ),
                )
                .await?;
                Ok(())
            }
        }
        Err(error) => {
            sqlx::query("UPDATE deployments SET scan_status='error',scan_error=$2,scan_finished_at=now() WHERE id=$1").bind(job.id).bind(&error).execute(conn).await.map_err(|_|failure())?;
            Err(error)
        }
    }
}
// Only deployment UUIDs present in this database authorize recovery cleanup.
pub(super) async fn reap(state: &AppState, conn: &mut PgConnection) -> Result<(), String> {
    let containers = state
        .docker
        .list_containers(Some(
            ListContainersOptionsBuilder::default()
                .all(true)
                .filters(&HashMap::from([(
                    "label".to_owned(),
                    vec!["io.ferrix.scan=helper".to_owned()],
                )]))
                .build(),
        ))
        .await
        .map_err(|_| failure())?;
    for c in containers {
        let Some(labels) = c.labels else { continue };
        let Some(job) = labels
            .get("io.ferrix.deployment")
            .and_then(|v| Uuid::parse_str(v).ok())
        else {
            continue;
        };
        let Some(app) = labels
            .get("io.ferrix.application")
            .and_then(|v| Uuid::parse_str(v).ok())
        else {
            continue;
        };
        let expected_name = format!("/ferrix-scan-{}", job.simple());
        if !c
            .names
            .as_ref()
            .is_some_and(|names| names.contains(&expected_name))
        {
            continue;
        }
        let terminal:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM deployments WHERE id=$1 AND application_id=$2 AND status IN ('succeeded','failed'))").bind(job).bind(app).fetch_one(&mut *conn).await.map_err(|_|failure())?;
        if terminal && let Some(container) = c.id {
            remove(state, &container, &work(job), job, app).await?;
        }
    }
    // Catch work volumes left by a crash before helper-container creation.
    let volumes = state
        .docker
        .list_volumes(Some(
            bollard::query_parameters::ListVolumesOptionsBuilder::default()
                .filters(&HashMap::from([(
                    "label".to_owned(),
                    vec!["io.ferrix.scan=work".to_owned()],
                )]))
                .build(),
        ))
        .await
        .map_err(|_| failure())?;
    for volume in volumes.volumes.unwrap_or_default() {
        let labels = &volume.labels;
        let Some(job) = labels
            .get("io.ferrix.deployment")
            .and_then(|v| Uuid::parse_str(v).ok())
        else {
            continue;
        };
        let Some(app) = labels
            .get("io.ferrix.application")
            .and_then(|v| Uuid::parse_str(v).ok())
        else {
            continue;
        };
        let terminal:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM deployments WHERE id=$1 AND application_id=$2 AND status IN ('succeeded','failed'))").bind(job).bind(app).fetch_one(&mut *conn).await.map_err(|_|failure())?;
        if terminal {
            remove(
                state,
                &format!("ferrix-scan-{}", job.simple()),
                &volume.name,
                job,
                app,
            )
            .await?;
        }
    }
    Ok(())
}

pub(super) async fn cleanup_service(state: &AppState, service: Uuid) -> Result<(), String> {
    let volumes = state
        .docker
        .list_volumes(Some(
            bollard::query_parameters::ListVolumesOptionsBuilder::default()
                .filters(&HashMap::from([(
                    "label".to_owned(),
                    vec![
                        format!("io.ferrix.application={service}"),
                        "io.ferrix.scan=work".into(),
                        "io.ferrix.managed=true".into(),
                    ],
                )]))
                .build(),
        ))
        .await
        .map_err(|_| failure())?;
    for volume in volumes.volumes.unwrap_or_default() {
        let Some(job) = volume
            .labels
            .get("io.ferrix.deployment")
            .and_then(|v| Uuid::parse_str(v).ok())
        else {
            continue;
        };
        remove(
            state,
            &format!("ferrix-scan-{}", job.simple()),
            &volume.name,
            job,
            service,
        )
        .await?;
    }
    Ok(())
}

pub(super) async fn details(
    State(state): State<AppState>,
    id: Identity,
    Path((service, deployment)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    app_access(&state, &id, service).await?;
    let mut value:Value=sqlx::query_scalar("SELECT jsonb_build_object('status',scan_status,'summary',scan_summary,'findings',scan_report,'error',scan_error,'started_at',scan_started_at,'finished_at',scan_finished_at) FROM deployments WHERE id=$1 AND application_id=$2").bind(deployment).bind(service).fetch_optional(&state.pool).await?.ok_or_else(missing)?;
    if crate::auth::permissions::manager(&id)
        && value["status"] == "blocked"
        && scan_override::eligible_report(&value)
    {
        value["can_override"] = json!(
            scan_override::available(&mut *state.pool.acquire().await?, service, deployment)
                .await?
        );
    }
    Ok(Json(value))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn oci_index_requires_matching_layers_platform_and_configuration() {
        let image = bollard::models::ImageInspect {
            id: Some("sha256:index".into()),
            architecture: Some("arm64".into()),
            os: Some("linux".into()),
            config: Some(Default::default()),
            root_fs: Some(bollard::models::ImageInspectRootFs {
                typ: "layers".into(),
                layers: Some(vec!["sha256:layer".into()]),
            }),
            ..Default::default()
        };
        let mut value = json!({"SchemaVersion":2,"ArtifactType":"container_image","Metadata":{"ImageID":format!("sha256:{}","a".repeat(64)),"DiffIDs":["sha256:layer"],"ImageConfig":{"architecture":"arm64","os":"linux","config":{}}},"Results":[]});
        let (summary, _, blocked) = report(
            &Default::default(),
            ScanPolicy::Recommended,
            value.clone(),
            "sha256:index",
            Some(&image),
        )
        .unwrap();
        assert!(!blocked);
        assert_eq!(summary["inventory_detected"], false);
        value["Metadata"]["ImageConfig"]["config"]["User"] = json!("1000");
        assert!(
            report(
                &Default::default(),
                ScanPolicy::Recommended,
                value.clone(),
                "sha256:index",
                Some(&image)
            )
            .is_err()
        );
        value["Metadata"]["ImageConfig"]["config"] = json!({});
        value["Metadata"]["DiffIDs"] = json!(["sha256:other"]);
        assert!(
            report(
                &Default::default(),
                ScanPolicy::Recommended,
                value,
                "sha256:index",
                Some(&image)
            )
            .is_err()
        );
    }
    #[test]
    fn sanitizes_and_bounds_reports_without_losing_blocking_counts() {
        let issues: Vec<_> = (0..250).map(|index| json!({"Severity":if index==249 {"CRITICAL"} else {"LOW"},"FixedVersion":"2","PkgName":format!("{}\n", "x".repeat(300)),"VulnerabilityID":format!("CVE-{index}")})).collect();
        let value = json!({"SchemaVersion":2,"ArtifactType":"container_image","Metadata":{"ImageID":"sha256:test"},"Results":[{"Vulnerabilities":issues}]});
        let (summary, findings, blocked) = report(
            &Default::default(),
            ScanPolicy::Recommended,
            value,
            "sha256:test",
            None,
        )
        .unwrap();
        assert!(blocked);
        assert_eq!(summary["total"], 250);
        assert_eq!(summary["shown"], 200);
        assert_eq!(findings[0]["severity"], "CRITICAL");
        assert_eq!(findings[0]["package"].as_str().unwrap().len(), 180);
        assert!(!findings[0]["package"].as_str().unwrap().contains('\n'));
        let unfixed = json!({"SchemaVersion":2,"ArtifactType":"container_image","Metadata":{"ImageID":"sha256:test"},"Results":[{"Vulnerabilities":[{"Severity":"CRITICAL","FixedVersion":""}]}]});
        assert!(
            !report(
                &Default::default(),
                ScanPolicy::Recommended,
                unfixed,
                "sha256:test",
                None
            )
            .unwrap()
            .2
        );
    }
    #[test]
    fn validates_identity_and_blocks_only_fixable_severe_findings() {
        let fixture = json!({"SchemaVersion":2,"ArtifactType":"container_image","Metadata":{"ImageID":"sha256:test"},"Results":[{"Vulnerabilities":[{"Severity":"HIGH","FixedVersion":"2","VulnerabilityID":"CVE-test","PkgName":"pkg"},{"Severity":"CRITICAL"},{"Severity":"LOW","FixedVersion":"3"}]}]});
        let (summary, findings, blocked) = report(
            &Default::default(),
            ScanPolicy::Recommended,
            fixture.clone(),
            "sha256:test",
            None,
        )
        .unwrap();
        assert!(blocked);
        assert_eq!(summary["fixable_high_critical"], 1);
        assert_eq!(summary["unfixed_high_critical"], 1);
        assert_eq!(findings[0]["severity"], "CRITICAL");
        assert!(
            report(
                &Default::default(),
                ScanPolicy::Recommended,
                fixture,
                "sha256:other",
                None
            )
            .is_err()
        );
        assert!(
            report(
                &Default::default(),
                ScanPolicy::Recommended,
                json!({}),
                "sha256:test",
                None
            )
            .is_err()
        );
    }

    #[test]
    fn policy_counts_only_fixable_findings_at_or_above_threshold() {
        let issues: Vec<_> = ["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"]
            .into_iter()
            .map(|severity| json!({"Severity":severity,"FixedVersion":"2"}))
            .chain([json!({"Severity":"CRITICAL"})])
            .collect();
        let fixture = json!({"SchemaVersion":2,"ArtifactType":"container_image","Metadata":{"ImageID":"sha256:test"},"Results":[{"Vulnerabilities":issues}]});
        for (policy, count) in [
            (ScanPolicy::Strict, 3),
            (ScanPolicy::Recommended, 2),
            (ScanPolicy::CriticalOnly, 1),
        ] {
            let (summary, _, blocked) = report(
                &Default::default(),
                policy,
                fixture.clone(),
                "sha256:test",
                None,
            )
            .unwrap();
            assert!(blocked);
            assert_eq!(summary["blocking_count"], count);
            assert_eq!(summary["scan_policy"], json!(policy));
            assert_eq!(summary["fixable_high_critical"], 2);
            let mut high = fixture.clone();
            high["Results"][0]["Vulnerabilities"] =
                json!([{"Severity":"HIGH","FixedVersion":"2"},{"Severity":"CRITICAL"}]);
            assert_eq!(
                report(&Default::default(), policy, high, "sha256:test", None)
                    .unwrap()
                    .2,
                policy != ScanPolicy::CriticalOnly
            );
        }
    }
}

#[cfg(test)]
mod load;
