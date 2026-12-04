use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Request, StatusCode},
};
use ferrix_api::{AppState, auth::AuthConfig, router};
use futures_util::FutureExt;
use serde_json::{Value, json};
use sqlx::{Executor, PgPool, postgres::PgPoolOptions};
use std::{panic::AssertUnwindSafe, sync::Arc};
use tower::ServiceExt;
use uuid::Uuid;
const ORIGIN: &str = "http://127.0.0.1:5173";
async fn call(
    app: &Router,
    method: &str,
    path: &str,
    cookie: &str,
    body: Value,
) -> (StatusCode, Value, HeaderMap) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(path)
                .header("cookie", cookie)
                .header("origin", ORIGIN)
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = to_bytes(response.into_body(), 1_048_576).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        headers,
    )
}
#[tokio::test]
#[ignore = "requires FERRIX_TEST_DATABASE_URL"]
async fn test_email_requires_admin_fresh_identity_and_valid_saved_settings() {
    let url = std::env::var("FERRIX_TEST_DATABASE_URL").unwrap();
    let admin = PgPoolOptions::new().connect(&url).await.unwrap();
    let schema = format!("test_email_{}", Uuid::new_v4().simple());
    admin
        .execute(format!("CREATE SCHEMA {schema}").as_str())
        .await
        .unwrap();
    let namespace = schema.clone();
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
    let result = AssertUnwindSafe(async {
        sqlx::migrate!().run(&pool).await.unwrap();
        let app = router(AppState {
            image_scanner: std::sync::Arc::new(ferrix_api::deployments::DockerImageScanner),
            pool: pool.clone(),
            gateway: Default::default(),
            docker: bollard::Docker::connect_with_local_defaults().unwrap(),
            auth: Arc::new(AuthConfig {
                origin: ORIGIN.into(),
                secure: false,
                cookie_name: "test_email_session".into(),
                key: [42; 32],
            }),
        });
        check(&app, &pool).await;
    })
    .catch_unwind()
    .await;
    pool.close().await;
    admin
        .execute(format!("DROP SCHEMA {schema} CASCADE").as_str())
        .await
        .unwrap();
    if let Err(error) = result {
        std::panic::resume_unwind(error)
    }
}
async fn check(app: &Router, pool: &PgPool) {
    let path = "/api/v1/auth/platform-settings/email/test";
    assert_eq!(
        call(
            app,
            "POST",
            path,
            "",
            json!({"recipient":"support@example.com"})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    let (status, _, headers) = call(app, "POST", "/api/v1/auth/setup", "", json!({"name":"Email test admin","email":"mail-admin@example.com","password":"Disposable long mail test password!"})).await;
    assert_eq!(status, StatusCode::OK);
    let cookie = headers["set-cookie"].to_str().unwrap();
    assert_eq!(
        call(
            app,
            "POST",
            path,
            cookie,
            json!({"recipient":"invalid@local"})
        )
        .await
        .0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let (status, body, _) = call(
        app,
        "POST",
        path,
        cookie,
        json!({"recipient":"support@example.com"}),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(body.to_string().contains("Save a sender"));
    let (_, settings, _) = call(
        app,
        "GET",
        "/api/v1/auth/platform-settings",
        cookie,
        Value::Null,
    )
    .await;
    let revision = settings["email"]["revision"].as_i64().unwrap();
    let values = json!({"provider":"resend","from_address":"sender@example.com","from_name":"Ferrix","reply_to":" Support@Nimfi.Dev ","resend_api_key":"re_fixture_not_real"});
    assert_eq!(
        call(
            app,
            "POST",
            "/api/v1/auth/platform-settings/email",
            cookie,
            json!({"revision":revision,"values":values})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    let (_, saved, _) = call(
        app,
        "GET",
        "/api/v1/auth/platform-settings",
        cookie,
        Value::Null,
    )
    .await;
    assert_eq!(saved["email"]["reply_to"], "support@nimfi.dev");
    assert_eq!(saved["email"]["resend_api_key_configured"], true);
    assert!(saved["email"].get("resend_api_key").is_none());
    assert_eq!(
        call(
            app,
            "POST",
            "/api/v1/auth/platform-settings/email",
            cookie,
            json!({"revision":revision+1,"values":{"provider":"resend","reply_to":"bad"}})
        )
        .await
        .0,
        StatusCode::UNPROCESSABLE_ENTITY
    );

    pool.execute("UPDATE auth_sessions SET authenticated_at=now()-interval '16 minutes'")
        .await
        .unwrap();
    assert_eq!(
        call(
            app,
            "POST",
            path,
            cookie,
            json!({"recipient":"support@example.com"})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    pool.execute("UPDATE auth_sessions SET authenticated_at=now()")
        .await
        .unwrap();
    pool.execute("UPDATE auth_users SET system_role='user'")
        .await
        .unwrap();
    assert_eq!(
        call(
            app,
            "POST",
            path,
            cookie,
            json!({"recipient":"support@example.com"})
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
}
