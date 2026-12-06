use super::*;
#[test]
fn validates_jobs_and_serialization() {
    let config = Config {
        name: "Daily cleanup".into(),
        command: "echo ok".into(),
        cron: "0 9 * * *".into(),
        timezone: "Asia/Kuala_Lumpur".into(),
        enabled: true,
        timeout_seconds: 60,
        max_retries: 2,
    };
    assert!(validate(&config).is_ok());
    let value = json!({"name":"Daily cleanup","command":"echo ok","cron":"0 9 * * *","timezone":"Asia/Kuala_Lumpur","enabled":true,"timeout_seconds":60,"max_retries":2});
    assert!(serde_json::from_value::<Save>(value).is_ok());
    for bad in [
        Config {
            command: "".into(),
            ..config.clone()
        },
        Config {
            timeout_seconds: 301,
            ..config.clone()
        },
        Config {
            max_retries: 4,
            ..config.clone()
        },
        Config {
            cron: "* * * * * *".into(),
            ..config.clone()
        },
    ] {
        assert!(validate(&bad).is_err());
    }
}

use crate::deployments::test_support::*;
use futures_util::{FutureExt, StreamExt};
use std::panic::AssertUnwindSafe;
fn input(command: &str) -> Value {
    json!({"name":"Cleanup","command":command,"cron":"0 9 * * *","timezone":"Asia/Kuala_Lumpur","enabled":true,"timeout_seconds":5,"max_retries":1})
}
async fn new_job(f: &Fixture, command: &str) -> (Uuid, Uuid) {
    let response = f
        .request(
            "POST",
            &format!("/api/v1/services/{}/jobs", f.service),
            input(command),
        )
        .await;
    assert_eq!(response.status, StatusCode::CREATED, "{}", response.body);
    (
        serde_json::from_value(response.body["id"].clone()).unwrap(),
        serde_json::from_value(response.body["revision"].clone()).unwrap(),
    )
}
async fn queue(f: &Fixture, job: Uuid, revision: Uuid) -> Uuid {
    let response = f
        .request(
            "POST",
            &format!("/api/v1/services/{}/jobs/{job}/run", f.service),
            json!({"revision":revision}),
        )
        .await;
    assert_eq!(response.status, StatusCode::ACCEPTED, "{}", response.body);
    serde_json::from_value(response.body["id"].clone()).unwrap()
}
async fn result(f: &Fixture, run: Uuid) -> (String, i32, Option<i64>) {
    sqlx::query_as("SELECT status,attempts,exit_code FROM container_job_runs WHERE id=$1")
        .bind(run)
        .fetch_one(&f.state.pool)
        .await
        .unwrap()
}
#[tokio::test]
#[ignore = "requires own PostgreSQL; isolated job policy and authorization fixtures"]
async fn jobs_crud_cron_encryption_and_live_authorization() {
    let f = Fixture::new().await;
    let result=AssertUnwindSafe(async{
  let path=format!("/api/v1/services/{}/jobs",f.service);
  assert_eq!(call(&f.app,"POST",&path,&f.cookie,input("echo private-command"),&[],false).await.status,StatusCode::FORBIDDEN);
  let (job,revision)=new_job(&f,"echo private-command").await;
  let cipher:Vec<u8>=sqlx::query_scalar("SELECT config_cipher FROM container_jobs WHERE id=$1").bind(job).fetch_one(&f.state.pool).await.unwrap();
  assert!(!String::from_utf8_lossy(&cipher).contains("private-command"));
  assert!(crate::operations::crypt(&f.state,&purpose(Uuid::new_v4(),job),&cipher,false).is_err());
  assert_eq!(f.request("GET",&path,Value::Null).await.body["jobs"][0]["config"]["command"],"echo private-command");
  let mut bad=input("echo bad");bad["timeout_seconds"]=json!(301);
  assert_eq!(f.request("POST",&path,bad).await.status,StatusCode::UNPROCESSABLE_ENTITY);
  let run=queue(&f,job,revision).await;
  assert_eq!(f.request("POST",&format!("{path}/{job}/run"),json!({"revision":revision})).await.status,StatusCode::CONFLICT);
  let mut edit=input("echo changed");edit["revision"]=json!(revision);
  let reply=f.request("PUT",&format!("{path}/{job}"),edit.clone()).await;
  assert_eq!(reply.status,StatusCode::OK,"{}",reply.body);
  assert_eq!(result(&f,run).await.0,"skipped");
  assert_eq!(f.request("PUT",&format!("{path}/{job}"),edit).await.status,StatusCode::CONFLICT);
  let revision:Uuid=serde_json::from_value(reply.body["revision"].clone()).unwrap();
  // A due cron occurrence is queued once, then skipped rather than executed on a stopped service.
  sqlx::query("UPDATE container_jobs SET next_run_at=now()-interval '1 second' WHERE id=$1").bind(job).execute(&f.state.pool).await.unwrap();
  super::runner::cycle(&f.state).await.unwrap();
  let count:i64=sqlx::query_scalar("SELECT count(*) FROM container_job_runs WHERE job_id=$1 AND trigger_kind='cron'").bind(job).fetch_one(&f.state.pool).await.unwrap();assert_eq!(count,1);
  super::runner::cycle(&f.state).await.unwrap();
  assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM container_job_runs WHERE job_id=$1 AND trigger_kind='cron'").bind(job).fetch_one(&f.state.pool).await.unwrap(),1);
  sqlx::query("UPDATE container_jobs SET next_run_at=now()-interval '20 minutes' WHERE id=$1").bind(job).execute(&f.state.pool).await.unwrap();super::runner::cycle(&f.state).await.unwrap();
  assert_eq!(sqlx::query_scalar::<_,String>("SELECT status FROM container_job_runs WHERE job_id=$1 ORDER BY scheduled_at LIMIT 1").bind(job).fetch_one(&f.state.pool).await.unwrap(),"skipped");
  let run=queue(&f,job,revision).await;
  // Removing owner/admin authority blocks UI/API reads and execution, even for a platform admin.
  sqlx::query("UPDATE auth_members SET role='member' WHERE user_id=$1 AND organization_id=$2").bind(f.user).bind(f.org).execute(&f.state.pool).await.unwrap();
  assert_eq!(f.request("GET",&path,Value::Null).await.status,StatusCode::FORBIDDEN);
  assert_eq!(f.request("POST",&path,input("echo forbidden")).await.status,StatusCode::FORBIDDEN);
  assert_eq!(f.request("GET",&format!("{path}/runs/{run}"),Value::Null).await.status,StatusCode::FORBIDDEN);
  super::runner::cycle(&f.state).await.unwrap();assert_eq!(result(&f,run).await.0,"skipped");
  sqlx::query("UPDATE auth_members SET role='admin' WHERE user_id=$1 AND organization_id=$2").bind(f.user).bind(f.org).execute(&f.state.pool).await.unwrap();
  assert_eq!(f.request("GET",&path,Value::Null).await.status,StatusCode::OK);
  let banned_run=queue(&f,job,revision).await;
  sqlx::query("UPDATE auth_users SET banned=true WHERE id=$1").bind(f.user).execute(&f.state.pool).await.unwrap();
  super::runner::cycle(&f.state).await.unwrap();assert_eq!(result(&f,banned_run).await.0,"skipped");
  sqlx::query("UPDATE auth_users SET banned=false WHERE id=$1").bind(f.user).execute(&f.state.pool).await.unwrap();
  let foreign=Uuid::new_v4();sqlx::query("INSERT INTO auth_organizations(id,name) VALUES($1,'Other')").bind(foreign).execute(&f.state.pool).await.unwrap();
  sqlx::query("UPDATE projects SET organization_id=$1").bind(foreign).execute(&f.state.pool).await.unwrap();
  assert_eq!(f.request("GET",&path,Value::Null).await.status,StatusCode::NOT_FOUND);
  sqlx::query("UPDATE projects SET organization_id=$1").bind(f.org).execute(&f.state.pool).await.unwrap();
  assert_eq!(f.request("DELETE",&format!("{path}/{job}"),json!({"revision":revision})).await.status,StatusCode::NO_CONTENT);
  let count:i64=sqlx::query_scalar("SELECT count(*) FROM container_job_runs").fetch_one(&f.state.pool).await.unwrap();assert_eq!(count,0);
  assert!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM auth_audit WHERE action LIKE 'job.%'").fetch_one(&f.state.pool).await.unwrap()>=3);
 }).catch_unwind().await;
    f.finish().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}
#[tokio::test]
#[ignore = "requires own PostgreSQL and Docker; isolated command execution, timeout and retry"]
async fn owned_container_jobs_execute_retry_timeout_and_recover() {
    use bollard::{
        exec::{CreateExecOptions, StartExecOptions},
        models::{ContainerCreateBody, HostConfig},
    };
    let f = Fixture::new().await;
    let image = "debian:bookworm-slim";
    let pull = f
        .state
        .docker
        .create_image(
            Some(
                bollard::query_parameters::CreateImageOptionsBuilder::default()
                    .from_image(image)
                    .build(),
            ),
            None,
            None,
        )
        .collect::<Vec<_>>()
        .await;
    for item in pull {
        item.unwrap();
    }
    let container = f
        .state
        .docker
        .create_container(
            None::<bollard::query_parameters::CreateContainerOptions>,
            ContainerCreateBody {
                image: Some(image.into()),
                cmd: Some(vec!["sleep".into(), "600".into()]),
                labels: Some(std::collections::HashMap::from([
                    ("io.ferrix.managed".into(), "true".into()),
                    ("io.ferrix.application".into(), f.service.to_string()),
                ])),
                host_config: Some(HostConfig {
                    memory: Some(128 * 1024 * 1024),
                    pids_limit: Some(64),
                    network_mode: Some("none".into()),
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .await
        .unwrap()
        .id;
    let result=AssertUnwindSafe(async{
  f.state.docker.start_container(&container,None::<bollard::query_parameters::StartContainerOptions>).await.unwrap();
  sqlx::query("UPDATE applications SET active_container_id=$2 WHERE id=$1").bind(f.service).bind(&container).execute(&f.state.pool).await.unwrap();
  let path=format!("/api/v1/services/{}/jobs",f.service);
  let (job,revision)=new_job(&f,"printf 'hello-job'").await;let run=queue(&f,job,revision).await;
  let (stop,receiver)=tokio::sync::watch::channel(false);
  let scheduler=tokio::spawn(super::run(f.state.clone(),receiver));
  for _ in 0..50 {if result(&f,run).await.0=="succeeded"{break;}tokio::time::sleep(std::time::Duration::from_millis(100)).await;}
  let _=stop.send(true);scheduler.await.unwrap();
  assert_eq!(result(&f,run).await,("succeeded".into(),1,Some(0)));
  assert_eq!(f.request("GET",&format!("{path}/runs/{run}"),Value::Null).await.body["output"],"hello-job");
  let (job,revision)=new_job(&f,"if [ ! -f /tmp/ferrix-retried ]; then touch /tmp/ferrix-retried; echo first; exit 7; fi; echo second").await;
  let run=queue(&f,job,revision).await;super::runner::cycle(&f.state).await.unwrap();assert_eq!(result(&f,run).await,("queued".into(),1,Some(7)));
  sqlx::query("UPDATE container_job_runs SET next_attempt_at=now() WHERE id=$1").bind(run).execute(&f.state.pool).await.unwrap();super::runner::cycle(&f.state).await.unwrap();
  assert_eq!(result(&f,run).await,("succeeded".into(),2,Some(0)));
  assert!(f.request("GET",&format!("{path}/runs/{run}"),Value::Null).await.body["output"].as_str().unwrap().contains("second"));
  let mut config=input("trap '' TERM; sleep 10; echo escaped > /tmp/ferrix-timeout-escaped");config["timeout_seconds"]=json!(1);config["max_retries"]=json!(0);
  let reply=f.request("POST",&path,config).await;assert_eq!(reply.status,StatusCode::CREATED);
  let job:Uuid=serde_json::from_value(reply.body["id"].clone()).unwrap();let revision:Uuid=serde_json::from_value(reply.body["revision"].clone()).unwrap();let run=queue(&f,job,revision).await;
  super::runner::cycle(&f.state).await.unwrap();assert_eq!(result(&f,run).await.0,"timed_out");
  // Foreground descendants were killed; no delayed write may occur after the timeout.
  let (job,revision)=new_job(&f,r#"for p in /proc/[0-9]*/cmdline; do [ "$(tr '\000' ' ' < "$p" 2>/dev/null)" = 'sleep 10 ' ] && exit 1; done; test ! -f /tmp/ferrix-timeout-escaped"#).await;let check=queue(&f,job,revision).await;
  super::runner::cycle(&f.state).await.unwrap();assert_eq!(result(&f,check).await.0,"succeeded");
  let (job,revision)=new_job(&f,"head -c 10000 /dev/zero | tr '\\000' x").await;let run=queue(&f,job,revision).await;
  super::runner::cycle(&f.state).await.unwrap();assert_eq!(f.request("GET",&format!("{path}/runs/{run}"),Value::Null).await.body["output"].as_str().unwrap().len(),8192);
  // Simulate API observation loss after a known exec has started; recovery observes, never replays it.
  let (job,revision)=new_job(&f,"echo once >> /tmp/ferrix-recovery").await;let run=queue(&f,job,revision).await;
  let exec=f.state.docker.create_exec(&container,CreateExecOptions{cmd:Some(vec!["/bin/sh","-c","echo once >> /tmp/ferrix-recovery; sleep 1"]),..Default::default()}).await.unwrap();
  sqlx::query("UPDATE container_job_runs SET status='running',attempts=1,started_at=now(),exec_id=$2,container_id=$3 WHERE id=$1").bind(run).bind(&exec.id).bind(&container).execute(&f.state.pool).await.unwrap();
  f.state.docker.start_exec(&exec.id,Some(StartExecOptions{detach:true,..Default::default()})).await.unwrap();
  assert_eq!(f.request("POST",&format!("/api/v1/services/{}/control",f.service),json!({"operation":"stop"})).await.status,StatusCode::CONFLICT);
  assert_eq!(f.request("DELETE",&format!("{path}/{job}"),json!({"revision":revision})).await.status,StatusCode::CONFLICT);
  tokio::time::sleep(std::time::Duration::from_secs(2)).await;super::runner::cycle(&f.state).await.unwrap();assert_eq!(result(&f,run).await,("succeeded".into(),1,Some(0)));
  // Retries are bounded and exhaustion is terminal.
  let (job,revision)=new_job(&f,"exit 9").await;let run=queue(&f,job,revision).await;super::runner::cycle(&f.state).await.unwrap();assert_eq!(result(&f,run).await.0,"queued");
  sqlx::query("UPDATE container_job_runs SET next_attempt_at=now() WHERE id=$1").bind(run).execute(&f.state.pool).await.unwrap();super::runner::cycle(&f.state).await.unwrap();assert_eq!(result(&f,run).await,("failed".into(),2,Some(9)));
  // Lost authority before a retry prevents a second execution.
  let run=queue(&f,job,revision).await;super::runner::cycle(&f.state).await.unwrap();assert_eq!(result(&f,run).await.0,"queued");
  sqlx::query("UPDATE auth_members SET role='member' WHERE user_id=$1 AND organization_id=$2").bind(f.user).bind(f.org).execute(&f.state.pool).await.unwrap();
  sqlx::query("UPDATE container_job_runs SET next_attempt_at=now() WHERE id=$1").bind(run).execute(&f.state.pool).await.unwrap();super::runner::cycle(&f.state).await.unwrap();assert_eq!(result(&f,run).await.0,"skipped");
 }).catch_unwind().await;
    let _ = f
        .state
        .docker
        .remove_container(
            &container,
            Some(
                bollard::query_parameters::RemoveContainerOptionsBuilder::default()
                    .force(true)
                    .build(),
            ),
        )
        .await;
    f.finish().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}

#[tokio::test]
#[ignore = "requires own PostgreSQL; isolated cross-organization job deletion regression"]
async fn deletion_does_not_reveal_another_services_running_job() {
    let f = Fixture::new().await;
    let result = AssertUnwindSafe(async {
        let (org,project,environment,service,job,run,revision)=(Uuid::new_v4(),Uuid::new_v4(),Uuid::new_v4(),Uuid::new_v4(),Uuid::new_v4(),Uuid::new_v4(),Uuid::new_v4());
        sqlx::query("INSERT INTO auth_organizations(id,name) VALUES($1,'Foreign org')").bind(org).execute(&f.state.pool).await.unwrap();
        sqlx::query("INSERT INTO projects(id,name,organization_id) VALUES($1,'Foreign project',$2)").bind(project).bind(org).execute(&f.state.pool).await.unwrap();
        sqlx::query("INSERT INTO environments(id,project_id,name) VALUES($1,$2,'foreign')").bind(environment).bind(project).execute(&f.state.pool).await.unwrap();
        sqlx::query("INSERT INTO applications(id,environment_id,name,image,container_port) VALUES($1,$2,'Foreign app','debian:bookworm-slim',80)").bind(service).bind(environment).execute(&f.state.pool).await.unwrap();
        sqlx::query("INSERT INTO container_jobs(id,application_id,name,cron,timezone,config_cipher,revision) VALUES($1,$2,'Foreign job','* * * * *','UTC',$3,$4)").bind(job).bind(service).bind(vec![1u8]).bind(revision).execute(&f.state.pool).await.unwrap();
        sqlx::query("INSERT INTO container_job_runs(id,job_id,application_id,revision,config_cipher,trigger_kind,scheduled_at,attempts,started_at) VALUES($1,$2,$3,$4,$5,'manual',now(),1,now())").bind(run).bind(job).bind(service).bind(revision).bind(vec![1u8]).execute(&f.state.pool).await.unwrap();
        for status in ["queued","running"] {
            sqlx::query("UPDATE container_job_runs SET status=$2 WHERE id=$1").bind(run).bind(status).execute(&f.state.pool).await.unwrap();
            let reply=f.request("DELETE",&format!("/api/v1/services/{}/jobs/{job}",f.service),json!({"revision":revision})).await;
            assert_eq!(reply.status,StatusCode::CONFLICT);
            assert_eq!(reply.body["error"],"Job changed or was removed. Reload jobs.");
        }
        assert_eq!(sqlx::query_scalar::<_,i64>("SELECT count(*) FROM container_jobs WHERE id=$1").bind(job).fetch_one(&f.state.pool).await.unwrap(),1);
    }).catch_unwind().await;
    f.finish().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}
