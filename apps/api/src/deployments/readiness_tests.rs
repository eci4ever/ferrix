use super::test_support::*;
use super::*;
use futures_util::FutureExt;
use std::{panic::AssertUnwindSafe, time::Duration};

async fn api(f: &Fixture, method: &str, suffix: &str, value: Value) -> Reply {
    f.request(
        method,
        &format!("/api/v1/services/{}{suffix}", f.service),
        value,
    )
    .await
}
async fn deploy(f: &Fixture, wanted: &str) -> Value {
    assert_eq!(
        api(f, "POST", "/deploy", json!({})).await.status,
        StatusCode::ACCEPTED
    );
    terminal(f, wanted).await
}
async fn terminal(f: &Fixture, wanted: &str) -> Value {
    for _ in 0..180 {
        let rows = api(f, "GET", "/deployments", Value::Null).await.body;
        if matches!(rows[0]["status"].as_str(), Some("succeeded" | "failed")) {
            assert_eq!(rows[0]["status"], wanted, "{rows}");
            return rows[0].clone();
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    panic!("Readiness deployment did not finish");
}
async fn configure(f: &Fixture, value: Value) {
    let reply = api(f, "POST", "/configuration", value).await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
}
async fn restored(f: &Fixture, old: &Value) {
    for _ in 0..40 {
        let active: Option<String> =
            sqlx::query_scalar("SELECT active_container_id FROM applications WHERE id=$1")
                .bind(f.service)
                .fetch_one(&f.state.pool)
                .await
                .unwrap();
        assert_eq!(active.as_deref(), old["container_id"].as_str());
        let info = f
            .state
            .docker
            .inspect_container(active.as_deref().unwrap(), None)
            .await
            .unwrap();
        if info.state.and_then(|s| s.running) == Some(true) {
            // Failed candidate must be removed before restarting an exclusive instance.
            let running = f
                .state
                .docker
                .list_containers(Some(
                    bollard::query_parameters::ListContainersOptionsBuilder::default()
                        .filters(&std::collections::HashMap::from([(
                            "label".to_owned(),
                            vec![format!("io.ferrix.application={}", f.service)],
                        )]))
                        .build(),
                ))
                .await
                .unwrap();
            if running.len() == 1 {
                return;
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    panic!("Previous instance was not restored");
}
#[tokio::test]
#[ignore = "requires FERRIX_TEST_DATABASE_URL and Docker; isolated readiness/recovery fixtures"]
async fn readiness_http_tcp_command_timeout_and_snapshot_recovery() {
    let f = Fixture::new().await;
    let (stop, rx) = tokio::sync::watch::channel(false);
    let worker = tokio::spawn(run_worker(f.state.clone(), rx));
    let result=AssertUnwindSafe(async {
        let base=json!({"name":"Readiness test","image":"nginx:alpine","container_port":80,"environment":"","stop_grace_seconds":1,"command":["sh","-c","sleep 3; exec nginx -g 'daemon off;'"],"readiness":{"mode":"http","path":"/","command":[],"timeout_seconds":12}});
        let mut bad_first=base.clone();bad_first["readiness"]["path"]=json!("/missing-first");bad_first["readiness"]["timeout_seconds"]=json!(5);
        configure(&f,bad_first).await;deploy(&f,"failed").await;
        let active:Option<String>=sqlx::query_scalar("SELECT active_container_id FROM applications WHERE id=$1").bind(f.service).fetch_one(&f.state.pool).await.unwrap();
        assert!(active.is_none(),"A failed first deployment must never become active");
        configure(&f,base.clone()).await;
        let first=deploy(&f,"succeeded").await;
        assert!(first["logs"].as_str().unwrap().contains("Waiting for http readiness"));
        let mut config=base.clone();config["command"]=json!([]);config["readiness"]["mode"]=json!("tcp");
        configure(&f,config.clone()).await;let tcp=deploy(&f,"succeeded").await;
        config["readiness"]=json!({"mode":"http","path":"/missing-readiness","timeout_seconds":5});
        configure(&f,config.clone()).await;
        let failed=deploy(&f,"failed").await;
        assert!(failed["logs"].as_str().unwrap().contains("Readiness timed out after 5 seconds"));
        restored(&f,&tcp).await;
        assert_eq!(api(&f,"POST","/rollback",json!({"deployment_id":first["id"]})).await.status,StatusCode::ACCEPTED);
        let rolled=terminal(&f,"succeeded").await;
        assert!(rolled["logs"].as_str().unwrap().contains("Waiting for http readiness (12 second limit)"));
        assert_eq!(api(&f,"GET","/configuration",Value::Null).await.body["readiness"]["path"],"/missing-readiness");
        // Worker replacement must stop the previous instance, then restore it only after failed candidate cleanup.
        config["worker_mode"]=json!(true);config["command"]=json!(["sh","-c","trap 'exit 0' TERM INT; while :; do sleep 1 & wait $!; done"]);
        config["readiness"]=json!({"mode":"command","command":["true"],"timeout_seconds":10});
        configure(&f,config.clone()).await;let command=deploy(&f,"succeeded").await;
        let info=f.state.docker.inspect_container(command["container_id"].as_str().unwrap(),None).await.unwrap();
        assert_eq!(info.config.unwrap().healthcheck.unwrap().test.unwrap(),vec!["CMD","true"]);
        config["readiness"]=json!({"mode":"command","command":["false"],"timeout_seconds":5});
        configure(&f,config).await;deploy(&f,"failed").await;restored(&f,&command).await;
    }).catch_unwind().await;
    let _ = stop.send(true);
    worker.await.unwrap();
    let rows = f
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
    for row in rows {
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
