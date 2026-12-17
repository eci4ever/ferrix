use super::*;
use crate::deployments::test_support::Fixture;
use futures_util::{FutureExt, future::join_all};
use std::{panic::AssertUnwindSafe, time::Instant};

#[test]
fn large_report_keeps_late_blockers() {
    let rounds = if std::env::var("FERRIX_SCAN_BENCH").as_deref() == Ok("1") {
        10
    } else {
        1
    };
    let low = json!({"Severity":"LOW","PkgName":"test","InstalledVersion":"1","FixedVersion":"2","VulnerabilityID":"CVE-2026-1234","Description":"x".repeat(1024)});
    let mut issues = vec![low; 10000];
    issues[9999] = json!({"Severity":"HIGH","FixedVersion":"2","PkgName":"last","InstalledVersion":"1","VulnerabilityID":"CVE-2026-9999"});
    let mut input = json!({"SchemaVersion":2,"ArtifactType":"container_image","Metadata":{"ImageID":"test"},"Results":[{}]});
    input["Results"][0]["Vulnerabilities"] = Value::Array(issues);
    let bytes = serde_json::to_vec(&input).unwrap();
    drop(input);
    for _ in 0..rounds {
        let start = Instant::now();
        let (summary, rows, blocked) = report(
            &Default::default(),
            ScanPolicy::Recommended,
            serde_json::from_slice(&bytes).unwrap(),
            "test",
            None,
        )
        .unwrap();
        assert!(blocked);
        assert_eq!(summary["total"], 10000);
        assert_eq!(rows.as_array().unwrap().len(), 200);
        assert_eq!(rows[0]["package"], "last");
        eprintln!("large_report_us={}", start.elapsed().as_micros());
    }
}

async fn users(f: &Fixture) -> Vec<String> {
    let mut cookies = Vec::new();
    for _ in 0..64 {
        let id = Uuid::new_v4();
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        sqlx::query("WITH u AS (
            INSERT INTO auth_users(id,name,email,password_hash) VALUES($1,'Load user',$2,'unused') RETURNING id
        ), m AS (
            INSERT INTO auth_members(organization_id,user_id,role) SELECT $3,id,'member' FROM u RETURNING user_id
        ) INSERT INTO auth_sessions(id,token_hash,user_id,active_organization_id,user_agent,ip_address)
          SELECT gen_random_uuid(),$4,user_id,$3,'load','127.0.0.1' FROM m")
          .bind(id).bind(format!("{id}@example.invalid")).bind(f.org).bind(hex::encode(Sha256::digest(token.as_bytes()))).execute(&f.state.pool).await.unwrap();
        cookies.push(format!("{}={token}", f.state.auth.cookie_name));
    }
    cookies
}

async fn exercise(f: &Fixture) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!(
        "http://{}/api/v1/home-summary",
        listener.local_addr().unwrap()
    );
    // Dropping the server future closes the private listener even on a test panic.
    tokio::select! {
        result=axum::serve(listener,f.app.clone().into_make_service_with_connect_info::<std::net::SocketAddr>())=>panic!("test server stopped: {result:?}"),
        ()=workload(f,&url)=>{}
    }
}

async fn setup_workspace(f: &Fixture, large: bool) -> (usize, usize) {
    let image = "ghcr.io/eci4ever/ferrix-application-nginx@sha256:1c4677932569cb86dc4f80eb88c03eb564cae9b3b318583c7a756a24e8e03b9e";
    if large {
        assert_eq!(f.seed_projects(100).await.len(), 2000);
        crate::deployments::uploads::large_source(f, image).await;
        (101, 2001)
    } else {
        sqlx::query("UPDATE applications SET image=$1 WHERE id=$2")
            .bind(image)
            .bind(f.service)
            .execute(&f.state.pool)
            .await
            .unwrap();
        (1, 1)
    }
}

async fn workload(f: &Fixture, url: &str) {
    let soak = std::env::var("FERRIX_SOAK_SECONDS").ok().map(|v| {
        v.parse::<std::num::NonZeroU64>()
            .expect("positive duration in seconds")
            .get()
    });
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .unwrap();
    let cookies = users(f).await;
    let (projects, services) = setup_workspace(f, soak.is_some()).await;
    let endpoint = format!("/api/v1/applications/{}/deploy", f.service);
    let mut times = vec![];
    let began = Instant::now();
    for round in 1u64.. {
        if round > 1
            && soak.map_or(round > 10, |secs| {
                began.elapsed() >= Duration::from_secs(secs)
            })
        {
            break;
        }
        let start = Instant::now();
        let response = f.request("POST", &endpoint, json!({})).await;
        assert_eq!(response.status, StatusCode::ACCEPTED);
        loop {
            let wave = Instant::now();
            let client = &client;
            let requests = cookies.iter().map(|cookie| async move {
                let now = Instant::now();
                let reply = client
                    .get(url)
                    .header("cookie", cookie)
                    .send()
                    .await
                    .unwrap();
                assert_eq!(reply.status(), StatusCode::OK);
                let body: Value = reply.json().await.unwrap();
                assert_eq!(body["services"], services);
                assert_eq!(body["projects"], projects);
                assert_eq!(body["deployments_24h"], round);
                now.elapsed().as_micros()
            });
            times.extend(join_all(requests).await);
            if times.len() == 64 {
                eprintln!("first_wave_ms={}", wave.elapsed().as_millis());
            }
            let (status, scan): (String, String) = sqlx::query_as(
                "SELECT status,coalesce(scan_status,'') FROM deployments
                 WHERE application_id=$1 ORDER BY created_at DESC LIMIT 1",
            )
            .bind(f.service)
            .fetch_one(&f.state.pool)
            .await
            .unwrap();
            if status == "succeeded" {
                assert_eq!(scan, "passed");
                eprintln!("deploy={round} elapsed_ms={}", start.elapsed().as_millis());
                break;
            }
            assert!(
                matches!(status.as_str(), "queued" | "running"),
                "{status} {scan}"
            );
            assert!(start.elapsed() < Duration::from_secs(360));
            tokio::time::sleep(Duration::from_millis(500).saturating_sub(wave.elapsed())).await;
        }
    }
    eprintln!("traffic_ms={}", began.elapsed().as_millis());
    times.sort_unstable();
    eprintln!(
        "users=64 requests={} p50_us={} p95_us={}",
        times.len(),
        times[times.len() / 2],
        times[times.len() * 95 / 100]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "opt-in real Docker and Trivy load test"]
async fn sustained_deployments_with_users() {
    if std::env::var("FERRIX_DEPLOY_LOAD").as_deref() != Ok("1") {
        return;
    }
    let mut f = Fixture::new().await;
    // Give the worker a private cache namespace without changing HTTP origin checks.
    std::sync::Arc::make_mut(&mut f.state.auth).origin = format!("https://{}.invalid", f.service);
    let cache = scanner_cache(&f.state);
    f.state.image_scanner = std::sync::Arc::new(DockerImageScanner);
    eprintln!("fixture={}", f.service);
    let (stop, rx) = tokio::sync::watch::channel(false);
    let worker = tokio::spawn(crate::deployments::run_worker(f.state.clone(), rx));
    let result = AssertUnwindSafe(exercise(&f)).catch_unwind().await;
    let _ = stop.send(true);
    let stopped = worker.await;
    let cleaned = AssertUnwindSafe(cleanup(&f, &cache)).catch_unwind().await;
    f.finish().await;
    if let Err(err) = cleaned {
        std::panic::resume_unwind(err)
    }
    stopped.unwrap();
    if let Err(err) = result {
        std::panic::resume_unwind(err)
    }
}

#[test]
fn only_parse_complete_regular_report_files() {
    fn archive(name: &str, kind: tar::EntryType) -> Vec<u8> {
        let mut tar = tar::Builder::new(Vec::new());
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(kind);
        header.set_size(2);
        header.set_cksum();
        tar.append_data(&mut header, name, &b"{}"[..]).unwrap();
        tar.into_inner().unwrap()
    }
    let bytes = archive("report.json", tar::EntryType::Regular);
    assert_eq!(parse_archive(&bytes).unwrap(), json!({}));
    assert!(parse_archive(&bytes[..513]).is_err());
    assert!(parse_archive(&archive("wrong.json", tar::EntryType::Regular)).is_err());
    assert!(parse_archive(&archive("report.json", tar::EntryType::Symlink)).is_err());
}

#[test]
fn count_all_blockers_after_display_limit() {
    let mut issues = vec![json!({"Severity":"HIGH"}); 250];
    issues.extend(vec![json!({"Severity":"HIGH","FixedVersion":"2"}); 220]);
    issues.push(json!({"Severity":"CRITICAL","FixedVersion":"2"}));
    let input = json!({"SchemaVersion":2,"ArtifactType":"container_image","Metadata":{"ImageID":"test"},"Results":[{"Vulnerabilities":issues}]});
    let (summary, rows, blocked) = report(
        &Default::default(),
        ScanPolicy::Recommended,
        input,
        "test",
        None,
    )
    .unwrap();
    assert!(blocked);
    assert_eq!(summary["blocking_count"], 221);
    assert_eq!(summary["unfixed_high_critical"], 250);
    assert_eq!(rows[0]["severity"], "CRITICAL");
    assert!(
        rows.as_array()
            .unwrap()
            .iter()
            .all(|r| r["blocking"] == true)
    );
}

async fn cleanup(f: &Fixture, cache: &str) {
    let options = ListContainersOptionsBuilder::default()
        .all(true)
        .filters(&HashMap::from([(
            "label",
            vec![format!("io.ferrix.application={}", f.service)],
        )]))
        .build();
    let containers = f.state.docker.list_containers(Some(options)).await.unwrap();
    for c in containers {
        f.state
            .docker
            .remove_container(
                &c.id.unwrap(),
                Some(RemoveContainerOptionsBuilder::default().force(true).build()),
            )
            .await
            .unwrap();
    }
    let cleanup = match f.state.docker.inspect_volume(cache).await {
        Ok(v)
            if v.labels.get("io.ferrix.scan").map(String::as_str) == Some("cache")
                && v.labels.get("io.ferrix.managed").map(String::as_str) == Some("true") =>
        {
            f.state
                .docker
                .remove_volume(
                    cache,
                    None::<bollard::query_parameters::RemoveVolumeOptions>,
                )
                .await
        }
        Err(bollard::errors::Error::DockerResponseServerError {
            status_code: 404, ..
        }) => Ok(()),
        _ => panic!("could not confirm fixture cache ownership"),
    };

    let images = f
        .state
        .docker
        .list_images(None::<bollard::query_parameters::ListImagesOptions>)
        .await
        .unwrap();
    for image in images {
        if image.labels.get("io.ferrix.application") == Some(&f.service.to_string()) {
            f.state
                .docker
                .remove_image(
                    &image.id,
                    Some(
                        bollard::query_parameters::RemoveImageOptionsBuilder::default()
                            .force(true)
                            .build(),
                    ),
                    None,
                )
                .await
                .unwrap();
        }
    }
    cleanup.unwrap();
}
