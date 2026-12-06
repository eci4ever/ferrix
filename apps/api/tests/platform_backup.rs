use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use ferrix_api::{AppState, auth::AuthConfig, deployments::DockerImageScanner, router};
use serde_json::{Value, json};
use sqlx::{Executor, postgres::PgPoolOptions};
use std::sync::Arc;
use tower::ServiceExt;
use uuid::Uuid;
async fn call(
    app: &Router,
    method: &str,
    path: &str,
    cookie: &str,
    value: Value,
) -> (u16, Value, String) {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json")
        .header("origin", "http://127.0.0.1:5173");
    if !cookie.is_empty() {
        request = request.header("cookie", cookie)
    }
    let r = app
        .clone()
        .oneshot(request.body(Body::from(value.to_string())).unwrap())
        .await
        .unwrap();
    let status = r.status().as_u16();
    let cookie = r
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .to_owned();
    let bytes = to_bytes(r.into_body(), 150 * 1024 * 1024).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        cookie,
    )
}
#[tokio::test]
#[ignore = "requires own FERRIX_TEST_DATABASE_URL and Docker; exports and restores isolated schemas"]
async fn platform_backup_restores_records_offline_and_refuses_nonempty_targets() {
    let url = std::env::var("FERRIX_TEST_DATABASE_URL").unwrap();
    let admin = PgPoolOptions::new().connect(&url).await.unwrap();
    let source = format!("platform_backup_{}", Uuid::new_v4().simple());
    let target = format!("platform_restore_{}", Uuid::new_v4().simple());
    for schema in [&source, &target] {
        admin
            .execute(format!("CREATE SCHEMA {schema}").as_str())
            .await
            .unwrap();
    }
    let namespace = source.clone();
    let pool = PgPoolOptions::new()
        .max_connections(8)
        .after_connect(move |conn, _| {
            let query = format!("SET search_path TO {namespace}");
            Box::pin(async move {
                conn.execute(query.as_str()).await?;
                Ok(())
            })
        })
        .connect(&url)
        .await
        .unwrap();
    sqlx::migrate!("./migrations").run(&pool).await.unwrap();
    let state = AppState {
        pool: pool.clone(),
        gateway: Default::default(),
        docker: bollard::Docker::connect_with_defaults().unwrap(),
        image_scanner: Arc::new(DockerImageScanner),
        auth: Arc::new(AuthConfig {
            origin: "http://127.0.0.1:5173".into(),
            secure: false,
            cookie_name: "backup_session".into(),
            key: [77; 32],
        }),
    };
    let app = router(state.clone());
    let (code,_,cookie)=call(&app,"POST","/api/v1/auth/setup","",json!({"name":"Backup Owner","email":"backup@example.test","password":"VerySecurePassword123!"})).await;
    assert_eq!(code, 200);
    let (code, project, _) = call(
        &app,
        "POST",
        "/api/v1/projects",
        &cookie,
        json!({"name":"Recovered Project","description":"snapshot test"}),
    )
    .await;
    assert_eq!(code, 201, "{project}");
    let environment = Uuid::new_v4();
    let service = Uuid::new_v4();
    let upload = Uuid::new_v4();
    sqlx::query("INSERT INTO environments(id,project_id,name) VALUES($1,$2,'backup-test')")
        .bind(environment)
        .bind(Uuid::parse_str(project["id"].as_str().unwrap()).unwrap())
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO applications(id,environment_id,name,image,container_port) VALUES($1,$2,'Recovered app','nginx:alpine',80)").bind(service).bind(environment).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO application_source_uploads(id,application_id,archive,sha256,context,dockerfile,preview) VALUES($1,$2,$3,repeat('a',64),'.','Dockerfile','{}')").bind(upload).bind(service).bind(vec![0u8,1,2,255]).execute(&pool).await.unwrap();
    sqlx::query("UPDATE applications SET source_upload_id=$2 WHERE id=$1")
        .bind(service)
        .bind(upload)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO backup_policies(application_id,enabled,next_run_at) VALUES($1,true,now())",
    )
    .bind(service)
    .execute(&pool)
    .await
    .unwrap();
    let jobs_path = format!("/api/v1/services/{service}/jobs");
    let (code,job,_) = call(&app,"POST",&jobs_path,&cookie,json!({"name":"Recovered job","command":"echo restored-job","cron":"* * * * *","timezone":"UTC","enabled":true,"timeout_seconds":60,"max_retries":0})).await;
    assert_eq!(code, 201, "{job}");
    let command_job: Uuid = serde_json::from_value(job["id"].clone()).unwrap();
    sqlx::query("INSERT INTO container_job_runs(id,job_id,application_id,revision,config_cipher,trigger_kind,scheduled_at,status) SELECT $1,id,application_id,revision,config_cipher,'cron',now(),'running' FROM container_jobs WHERE id=$2")
        .bind(Uuid::new_v4()).bind(command_job).execute(&pool).await.unwrap();
    let (code, data, _) = call(&app, "POST", "/api/v1/platform/backup", &cookie, json!({})).await;
    assert_eq!(code, 200, "{data}");
    let directory = tempfile::tempdir().unwrap();
    let file = directory.path().join("platform.fcp");
    std::fs::write(
        &file,
        hex::decode(data["archive_hex"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    let mut target_url = url::Url::parse(&url).unwrap();
    target_url
        .query_pairs_mut()
        .append_pair("options", &format!("-csearch_path={target}"));
    let output = directory.path().join("recovered.env");
    let result = tokio::process::Command::new(env!("CARGO_BIN_EXE_ferrix-api"))
        .arg("--restore-platform")
        .arg(&file)
        .env("DATABASE_URL", target_url.as_str())
        .env(
            "FERRIX_RECOVERY_KEY",
            data["recovery_key"].as_str().unwrap(),
        )
        .env("FERRIX_RECOVERY_ENV_FILE", &output)
        .output()
        .await
        .unwrap();
    assert!(
        result.status.success(),
        "restore: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    let projects: i64 = sqlx::query_scalar(&format!(
        "SELECT count(*) FROM {target}.projects WHERE name='Recovered Project'"
    ))
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(projects, 1);
    let restored_upload: Option<Uuid> = sqlx::query_scalar(&format!(
        "SELECT source_upload_id FROM {target}.applications WHERE id=$1"
    ))
    .bind(service)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(restored_upload, Some(upload));
    let restored_bytes: Vec<u8> = sqlx::query_scalar(&format!(
        "SELECT archive FROM {target}.application_source_uploads WHERE id=$1"
    ))
    .bind(upload)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(restored_bytes, vec![0, 1, 2, 255]);
    let automated: bool = sqlx::query_scalar(&format!(
        "SELECT enabled FROM {target}.backup_policies WHERE application_id=$1"
    ))
    .bind(service)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!(!automated);
    let (enabled, next): (bool, Option<chrono::DateTime<chrono::Utc>>) = sqlx::query_as(&format!(
        "SELECT enabled,next_run_at FROM {target}.container_jobs WHERE id=$1"
    ))
    .bind(command_job)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!(!enabled);
    assert!(next.is_none());
    let status: String = sqlx::query_scalar(&format!(
        "SELECT status FROM {target}.container_job_runs WHERE job_id=$1"
    ))
    .bind(command_job)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(status, "skipped");
    let sessions: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {target}.auth_sessions"))
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(sessions, 0);
    // Verify the real recovery response, not just the SQL flag: the encrypted snapshot was enabled.
    let restored_pool = PgPoolOptions::new()
        .max_connections(8)
        .connect(target_url.as_str())
        .await
        .unwrap();
    let restored_app = router(AppState {
        pool: restored_pool.clone(),
        ..state.clone()
    });
    let (code, login, restored_cookie) = call(
        &restored_app,
        "POST",
        "/api/v1/auth/sign-in",
        "",
        json!({"email":"backup@example.test","password":"VerySecurePassword123!"}),
    )
    .await;
    assert_eq!(code, 200, "{login}");
    let (code, jobs, _) = call(
        &restored_app,
        "GET",
        &jobs_path,
        &restored_cookie,
        Value::Null,
    )
    .await;
    assert_eq!(code, 200, "{jobs}");
    assert_eq!(jobs["jobs"][0]["config"]["enabled"], false);
    assert!(jobs["jobs"][0]["next_run_at"].is_null());
    assert_eq!(jobs["jobs"][0]["config"]["command"], "echo restored-job");
    restored_pool.close().await;
    let env = std::fs::read_to_string(&output).unwrap();
    assert!(env.contains(&hex::encode([77; 32])));
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(
        std::fs::metadata(&output).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let refused = tokio::process::Command::new(env!("CARGO_BIN_EXE_ferrix-api"))
        .arg("--restore-platform")
        .arg(&file)
        .env("DATABASE_URL", target_url.as_str())
        .env(
            "FERRIX_RECOVERY_KEY",
            data["recovery_key"].as_str().unwrap(),
        )
        .env(
            "FERRIX_RECOVERY_ENV_FILE",
            directory.path().join("second.env"),
        )
        .output()
        .await
        .unwrap();
    assert!(!refused.status.success());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("empty installation"));
    pool.close().await;
    for schema in [&source, &target] {
        admin
            .execute(format!("DROP SCHEMA {schema} CASCADE").as_str())
            .await
            .unwrap();
    }
    admin.close().await;
}
