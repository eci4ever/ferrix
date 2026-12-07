//! Owns only labelled, installation-scoped connector containers and credential volumes.
use super::*;
use bollard::{
    models::{
        ContainerCreateBody, HostConfig, Mount, MountTypeEnum, RestartPolicy,
        RestartPolicyNameEnum, VolumeCreateRequest,
    },
    query_parameters::{
        CreateContainerOptionsBuilder, CreateImageOptionsBuilder,
        DownloadFromContainerOptionsBuilder, ListContainersOptionsBuilder,
        ListVolumesOptionsBuilder, LogsOptionsBuilder, RemoveContainerOptionsBuilder,
        UploadToContainerOptionsBuilder,
    },
};
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, io::Read};
const IMAGE: &str = "cloudflare/cloudflared:2026.11.2@sha256:55c7e3e8d89d5e8d20b75a82f3602cbf98e06db406e73e282073cfdc5a9a3af6";
const SCOPE: &str = "io.ferrix.tunnel.scope";
fn scope(state: &AppState) -> String {
    let mut hash = Sha256::new();
    hash.update(state.auth.key);
    hash.update(state.auth.origin.as_bytes());
    hash.update(
        std::env::var("FERRIX_INGRESS_NETWORK")
            .unwrap_or_default()
            .as_bytes(),
    );
    hex::encode(hash.finalize())[..16].to_owned()
}
fn labels(state: &AppState) -> HashMap<String, String> {
    HashMap::from([
        (SCOPE.into(), scope(state)),
        ("io.ferrix.managed".into(), "true".into()),
    ])
}
fn name(state: &AppState, revision: i64) -> String {
    format!("ferrix-tunnel-{}-r{revision}", scope(state))
}
pub(super) async fn network(state: &AppState, name: &str) -> Result<(), ()> {
    let net = state
        .docker
        .inspect_network(name, None)
        .await
        .map_err(|_| ())?;
    if net
        .labels
        .as_ref()
        .and_then(|l| l.get("io.ferrix.ingress"))
        .map(String::as_str)
        != Some(name)
    {
        return Err(());
    }
    Ok(())
}
pub(super) async fn proxy(state: &AppState, net: &str) -> Result<(String, String), ()> {
    network(state, net).await?;
    let found = state
        .docker
        .list_containers(Some(
            ListContainersOptionsBuilder::default()
                .filters(&HashMap::from([
                    ("network", vec![net]),
                    ("label", vec!["com.docker.compose.service=proxy"]),
                ]))
                .build(),
        ))
        .await
        .map_err(|_| ())?;
    if found.len() != 1 {
        return Err(());
    }
    let id = found[0].id.clone().ok_or(())?;
    let inspect = state
        .docker
        .inspect_container(&id, None)
        .await
        .map_err(|_| ())?;
    Ok((id, inspect.image.ok_or(())?))
}
async fn file(
    state: &AppState,
    container: &str,
    path: &str,
    expected: &str,
) -> Result<Vec<u8>, ()> {
    let mut stream = state.docker.download_from_container(
        container,
        Some(
            DownloadFromContainerOptionsBuilder::default()
                .path(path)
                .build(),
        ),
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| ())?;
        if bytes.len() + chunk.len() > 256 * 1024 {
            return Err(());
        }
        bytes.extend(chunk);
    }
    let mut archive = tar::Archive::new(std::io::Cursor::new(bytes));
    for entry in archive.entries().map_err(|_| ())? {
        let entry = entry.map_err(|_| ())?;
        if entry.header().entry_type().is_file()
            && entry
                .path()
                .map_err(|_| ())?
                .file_name()
                .and_then(|p| p.to_str())
                == Some(expected)
        {
            let mut data = Vec::new();
            entry
                .take(128 * 1024)
                .read_to_end(&mut data)
                .map_err(|_| ())?;
            return Ok(data);
        }
    }
    Err(())
}
pub(super) async fn status(state: &AppState, cfg: &Config, revision: i64) -> Value {
    let enabled = cfg.tunnel_enabled;
    let name = name(state, revision);
    let state_text = match state.docker.inspect_container(&name, None).await {
        Ok(c) => c
            .state
            .and_then(|s| s.status)
            .map(|s| s.to_string())
            .unwrap_or_else(|| "unknown".into()),
        Err(bollard::errors::Error::DockerResponseServerError {
            status_code: 404, ..
        }) => if enabled { "pending" } else { "disabled" }.into(),
        Err(_) => "unavailable".into(),
    };
    json!({"state":state_text,"enabled":enabled,"message":"Running confirms the container process only. Check Healthy status and published hostname configuration in Cloudflare."})
}
async fn owned_containers(state: &AppState) -> Result<Vec<bollard::models::ContainerSummary>, ()> {
    state
        .docker
        .list_containers(Some(
            ListContainersOptionsBuilder::default()
                .all(true)
                .filters(&HashMap::from([(
                    "label",
                    vec![format!("{SCOPE}={}", scope(state))],
                )]))
                .build(),
        ))
        .await
        .map_err(|_| ())
}
async fn remove(state: &AppState, id: &str) -> Result<(), ()> {
    let c = state
        .docker
        .inspect_container(id, None)
        .await
        .map_err(|_| ())?;
    if c.config
        .and_then(|c| c.labels)
        .as_ref()
        .and_then(|l| l.get(SCOPE))
        != Some(&scope(state))
    {
        return Err(());
    }
    state
        .docker
        .remove_container(
            id,
            Some(RemoveContainerOptionsBuilder::default().force(true).build()),
        )
        .await
        .map_err(|_| ())
}
async fn cleanup(state: &AppState, keep: Option<&str>) -> Result<(), ()> {
    for c in owned_containers(state).await? {
        let desired = c
            .names
            .as_ref()
            .is_some_and(|ns| ns.iter().any(|n| Some(n.trim_start_matches('/')) == keep));
        if !desired {
            remove(state, c.id.as_deref().ok_or(())?).await?;
        }
    }
    let volumes = state
        .docker
        .list_volumes(Some(
            ListVolumesOptionsBuilder::default()
                .filters(&HashMap::from([(
                    "label",
                    vec![format!("{SCOPE}={}", scope(state))],
                )]))
                .build(),
        ))
        .await
        .map_err(|_| ())?;
    for v in volumes.volumes.unwrap_or_default() {
        if Some(v.name.as_str()) != keep && v.labels.get(SCOPE) == Some(&scope(state)) {
            let _ = state
                .docker
                .remove_volume(
                    &v.name,
                    None::<bollard::query_parameters::RemoveVolumeOptions>,
                )
                .await;
        }
    }
    Ok(())
}
fn archive(token: &str) -> Result<Vec<u8>, ()> {
    let mut builder = tar::Builder::new(Vec::new());
    {
        let (name, bytes) = ("tunnel-token", token.as_bytes());
        let mut header = tar::Header::new_gnu();
        header.set_size(bytes.len() as u64);
        header.set_mode(0o400);
        header.set_uid(65532);
        header.set_gid(65532);
        header.set_cksum();
        builder
            .append_data(&mut header, name, bytes)
            .map_err(|_| ())?;
    }
    builder.into_inner().map_err(|_| ())
}
pub(super) async fn check_proxy(state: &AppState, net: &str) -> Result<(), ()> {
    let (id, _) = proxy(state, net).await?;
    let caddyfile = file(state, &id, "/etc/caddy/Caddyfile", "Caddyfile").await?;
    if !String::from_utf8_lossy(&caddyfile).contains(":8082") {
        return Err(());
    }
    Ok(())
}
async fn stage(
    state: &AppState,
    proxy: &str,
    image: &str,
    name: &str,
    token: &str,
) -> Result<(), ()> {
    let caddyfile = file(state, proxy, "/etc/caddy/Caddyfile", "Caddyfile").await?;
    if !String::from_utf8_lossy(&caddyfile).contains(":8082") {
        return Err(());
    }
    let volume = state
        .docker
        .create_volume(VolumeCreateRequest {
            name: Some(name.into()),
            labels: Some(labels(state)),
            ..Default::default()
        })
        .await
        .map_err(|_| ())?;
    if volume.labels.get(SCOPE) != Some(&scope(state)) {
        return Err(());
    }
    let helper = format!("{name}-stage");
    if state.docker.inspect_container(&helper, None).await.is_ok() {
        remove(state, &helper).await?;
    }
    state
        .docker
        .create_container(
            Some(
                CreateContainerOptionsBuilder::default()
                    .name(&helper)
                    .build(),
            ),
            ContainerCreateBody {
                image: Some(image.into()),
                entrypoint: Some(vec!["/bin/sh".into(), "-c".into()]),
                cmd: Some(vec!["sleep 120".into()]),
                labels: Some(labels(state)),
                host_config: Some(HostConfig {
                    network_mode: Some("none".into()),
                    readonly_rootfs: Some(true),
                    memory: Some(32 * 1024 * 1024),
                    nano_cpus: Some(250_000_000),
                    pids_limit: Some(16),
                    cap_drop: Some(vec!["ALL".into()]),
                    security_opt: Some(vec!["no-new-privileges:true".into()]),
                    mounts: Some(vec![Mount {
                        source: Some(name.into()),
                        target: Some("/work".into()),
                        typ: Some(MountTypeEnum::VOLUME),
                        ..Default::default()
                    }]),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .await
        .map_err(|_| ())?;
    let task = async {
        state
            .docker
            .start_container(
                &helper,
                None::<bollard::query_parameters::StartContainerOptions>,
            )
            .await
            .map_err(|_| ())?;
        state
            .docker
            .upload_to_container(
                &helper,
                Some(
                    UploadToContainerOptionsBuilder::default()
                        .path("/work")
                        .build(),
                ),
                bollard::body_full(archive(token)?.into()),
            )
            .await
            .map_err(|_| ())
    }
    .await;
    let _ = remove(state, &helper).await;
    task
}
pub(super) async fn reconcile(state: &AppState, cfg: &Config, revision: i64) -> Result<(), ()> {
    if !cfg.tunnel_enabled {
        return cleanup(state, None).await;
    }
    let name = name(state, revision);
    match state.docker.inspect_container(&name, None).await {
        Ok(c) => {
            if c.config
                .and_then(|c| c.labels)
                .as_ref()
                .and_then(|l| l.get(SCOPE))
                != Some(&scope(state))
            {
                return Err(());
            }
            if !c.state.is_some_and(|s| s.running == Some(true)) {
                state
                    .docker
                    .start_container(
                        &name,
                        None::<bollard::query_parameters::StartContainerOptions>,
                    )
                    .await
                    .map_err(|_| ())?;
            }
        }
        Err(bollard::errors::Error::DockerResponseServerError {
            status_code: 404, ..
        }) => {
            let (proxy, image) = proxy(state, &cfg.gateway.network).await?;
            let token = cfg.tunnel_token.as_deref().ok_or(())?;
            let mut pull = state.docker.create_image(
                Some(
                    CreateImageOptionsBuilder::default()
                        .from_image(IMAGE)
                        .build(),
                ),
                None,
                None,
            );
            while let Some(item) = pull.next().await {
                let info = item.map_err(|_| ())?;
                if info.error_detail.is_some() {
                    return Err(());
                }
            }
            stage(state, &proxy, &image, &name, token).await?;
            state
                .docker
                .create_container(
                    Some(CreateContainerOptionsBuilder::default().name(&name).build()),
                    ContainerCreateBody {
                        image: Some(IMAGE.into()),
                        user: Some("65532:65532".into()),
                        cmd: Some(vec![
                            "tunnel".into(),
                            "--no-autoupdate".into(),
                            "--metrics".into(),
                            "127.0.0.1:20241".into(),
                            "run".into(),
                            "--token-file".into(),
                            "/etc/ferrix/tunnel-token".into(),
                        ]),
                        labels: Some(labels(state)),
                        host_config: Some(HostConfig {
                            network_mode: Some(cfg.gateway.network.clone()),
                            readonly_rootfs: Some(true),
                            memory: Some(128 * 1024 * 1024),
                            nano_cpus: Some(500_000_000),
                            pids_limit: Some(64),
                            cap_drop: Some(vec!["ALL".into()]),
                            security_opt: Some(vec!["no-new-privileges:true".into()]),
                            restart_policy: Some(RestartPolicy {
                                name: Some(RestartPolicyNameEnum::UNLESS_STOPPED),
                                maximum_retry_count: None,
                            }),
                            mounts: Some(vec![Mount {
                                source: Some(name.clone()),
                                target: Some("/etc/ferrix".into()),
                                typ: Some(MountTypeEnum::VOLUME),
                                read_only: Some(true),
                                ..Default::default()
                            }]),
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                )
                .await
                .map_err(|_| ())?;
            state
                .docker
                .start_container(
                    &name,
                    None::<bollard::query_parameters::StartContainerOptions>,
                )
                .await
                .map_err(|_| ())?;
        }
        Err(_) => return Err(()),
    }
    // Keep old replicas until the new connector reports a registered edge connection.
    let mut logs = state.docker.logs(
        &name,
        Some(
            LogsOptionsBuilder::default()
                .stdout(true)
                .stderr(true)
                .tail("100")
                .build(),
        ),
    );
    let mut registered = false;
    while let Some(line) = logs.next().await {
        if line
            .map_err(|_| ())?
            .to_string()
            .contains("Registered tunnel connection")
        {
            registered = true;
        }
    }
    if registered {
        cleanup(state, Some(&name)).await?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn credentials_archive_contains_only_private_token() {
        let bytes = archive("connector-secret").unwrap();
        let mut tar = tar::Archive::new(std::io::Cursor::new(bytes));
        let entries = tar
            .entries()
            .unwrap()
            .map(|e| {
                let e = e.unwrap();
                (
                    e.path().unwrap().into_owned(),
                    e.header().mode().unwrap(),
                    e.header().uid().unwrap(),
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].0, PathBuf::from("tunnel-token"));
        assert_eq!(entries[0].1, 0o400);
        assert_eq!(entries[0].2, 65532);
    }
    use std::path::PathBuf;
}

#[cfg(test)]
mod docker_tests {
    use super::*;
    use crate::deployments::test_support::Fixture;
    use bollard::exec::{CreateExecOptions, StartExecResults};
    #[tokio::test]
    #[ignore = "requires Docker and PostgreSQL"]
    async fn ingress_connector_material_is_readable_only_by_connector_uid() {
        let mut f = Fixture::new().await;
        f.state.auth = std::sync::Arc::new(crate::auth::AuthConfig {
            origin: f.state.auth.origin.clone(),
            secure: false,
            cookie_name: "connector-test".into(),
            key: rand::random(),
        });
        let resource = name(&f.state, 1);
        let proxy_name = format!("{resource}-proxy");
        let image = "caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0";
        let result=async {
            let mut pull=f.state.docker.create_image(Some(CreateImageOptionsBuilder::default().from_image(image).build()),None,None);
            while let Some(info)=pull.next().await {info.map_err(|_|())?;}
            f.state.docker.create_container(Some(CreateContainerOptionsBuilder::default().name(&proxy_name).build()),ContainerCreateBody{image:Some(image.into()),labels:Some(labels(&f.state)),host_config:Some(HostConfig{network_mode:Some("none".into()),memory:Some(64*1024*1024),..Default::default()}),..Default::default()}).await.map_err(|_|())?;
            let caddy="{\n admin off\n}\nhttp://:8082 {\n respond ok\n}\n";
            let mut tar=tar::Builder::new(Vec::new());let mut header=tar::Header::new_gnu();header.set_size(caddy.len() as u64);header.set_mode(0o644);header.set_cksum();tar.append_data(&mut header,"Caddyfile",caddy.as_bytes()).unwrap();
            f.state.docker.upload_to_container(&proxy_name,Some(UploadToContainerOptionsBuilder::default().path("/etc/caddy").build()),bollard::body_full(tar.into_inner().unwrap().into())).await.map_err(|_|())?;
            f.state.docker.start_container(&proxy_name,None::<bollard::query_parameters::StartContainerOptions>).await.map_err(|_|())?;
            let mut staged=false;
            for _ in 0..20 {
                if stage(&f.state,&proxy_name,image,&resource,"disposable-connector-secret").await.is_ok(){staged=true;break;}
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            if !staged {return Err(());}
            let reader=format!("{resource}-reader");
            f.state.docker.create_container(Some(CreateContainerOptionsBuilder::default().name(&reader).build()),ContainerCreateBody{image:Some(image.into()),user:Some("65532:65532".into()),entrypoint:Some(vec!["/bin/sh".into(),"-c".into()]),cmd:Some(vec!["sleep 60".into()]),labels:Some(labels(&f.state)),host_config:Some(HostConfig{network_mode:Some("none".into()),readonly_rootfs:Some(true),mounts:Some(vec![Mount{source:Some(resource.clone()),target:Some("/work".into()),typ:Some(MountTypeEnum::VOLUME),read_only:Some(true),..Default::default()}]),..Default::default()}),..Default::default()}).await.map_err(|_|())?;
            f.state.docker.start_container(&reader,None::<bollard::query_parameters::StartContainerOptions>).await.map_err(|_|())?;
            let exec=f.state.docker.create_exec(&reader,CreateExecOptions{cmd:Some(vec!["/bin/sh","-c","test -r /work/tunnel-token && test ! -w /work/tunnel-token && test \"$(stat -c %a /work/tunnel-token)\" = 400"]),attach_stdout:Some(true),attach_stderr:Some(true),..Default::default()}).await.map_err(|_|())?;
            if let StartExecResults::Attached{mut output,..}=f.state.docker.start_exec(&exec.id,None).await.map_err(|_|())? {while let Some(line)=output.next().await {line.map_err(|_|())?;}}
            if f.state.docker.inspect_exec(&exec.id).await.map_err(|_|())?.exit_code!=Some(0){return Err(());}
            Ok(())
        }.await;
        let _ = cleanup(&f.state, None).await;
        f.finish().await;
        assert!(
            result.is_ok(),
            "Connector credential staging must work with read-only mounts and non-root UID"
        );
    }
}
