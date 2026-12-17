use super::*;
use axum::http::HeaderMap;
use axum::{
    body::{Body, to_bytes},
    http::Request,
};
use sqlx::{Executor, postgres::PgPoolOptions};
use std::sync::Arc;
use tower::ServiceExt;
pub(crate) const ORIGIN: &str = "http://127.0.0.1:5173";
pub(crate) struct Fixture {
    pub state: AppState,
    pub app: Router,
    pub cookie: String,
    pub service: Uuid,
    pub org: Uuid,
    pub user: Uuid,
    pub admin: sqlx::PgPool,
    pub schema: String,
}
pub(crate) struct Reply {
    pub status: StatusCode,
    pub body: Value,
    pub headers: HeaderMap,
}
pub(crate) async fn call(
    app: &Router,
    method: &str,
    path: &str,
    cookie: &str,
    body: Value,
    extra: &[(&str, String)],
    origin: bool,
) -> Reply {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json");
    if !cookie.is_empty() {
        request = request.header("cookie", cookie)
    }
    if origin {
        request = request.header("origin", ORIGIN)
    }
    for (name, value) in extra {
        request = request.header(*name, value)
    }
    let response = app
        .clone()
        .oneshot(
            request
                .body(Body::from(if let Some(body) = body.as_str() {
                    body.to_owned()
                } else {
                    body.to_string()
                }))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = to_bytes(response.into_body(), 2 * 1024 * 1024)
        .await
        .unwrap();
    Reply {
        status,
        headers,
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    }
}
impl Fixture {
    pub(crate) async fn new() -> Self {
        let url = std::env::var("FERRIX_TEST_DATABASE_URL").unwrap();
        let admin = PgPoolOptions::new().connect(&url).await.unwrap();
        let schema = format!("github_test_{}", Uuid::new_v4().simple());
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
        sqlx::migrate!().run(&pool).await.unwrap();
        let state = AppState {
            image_scanner: std::sync::Arc::new(FixtureScanner),
            pool,
            gateway: Default::default(),
            docker: bollard::Docker::connect_with_defaults().unwrap(),
            auth: Arc::new(crate::auth::AuthConfig {
                origin: ORIGIN.into(),
                secure: false,
                cookie_name: "github_test_session".into(),
                key: [42; 32],
            }),
        };
        let app = crate::router(state.clone());
        let reply=call(&app,"POST","/api/v1/auth/setup","",json!({"name":"Git owner","email":"git-owner@example.com","password":"Long disposable GitHub password!"}),&[],true).await;
        assert_eq!(reply.status, StatusCode::OK);
        let cookie = reply.headers["set-cookie"].to_str().unwrap().to_owned();
        let identity = call(
            &app,
            "GET",
            "/api/v1/auth/session",
            &cookie,
            Value::Null,
            &[],
            false,
        )
        .await
        .body;
        let org = Uuid::parse_str(identity["organization_id"].as_str().unwrap()).unwrap();
        let user = Uuid::parse_str(identity["user_id"].as_str().unwrap()).unwrap();
        let project = call(
            &app,
            "POST",
            "/api/v1/projects",
            &cookie,
            json!({"name":"Git project"}),
            &[],
            true,
        )
        .await
        .body;
        let project = Uuid::parse_str(project["id"].as_str().unwrap()).unwrap();
        let env = call(
            &app,
            "GET",
            &format!("/api/v1/projects/{project}/environments"),
            &cookie,
            Value::Null,
            &[],
            false,
        )
        .await
        .body;
        let environment = Uuid::parse_str(env["environments"][0]["id"].as_str().unwrap()).unwrap();
        let service=call(&app,"POST",&format!("/api/v1/environments/{environment}/services"),&cookie,json!({"kind":"application","name":"Git web","image":"nginx:alpine","container_port":80,"environment":""}),&[],true).await;
        assert_eq!(service.status, StatusCode::CREATED);
        let service = Uuid::parse_str(service.body["id"].as_str().unwrap()).unwrap();
        Self {
            state,
            app,
            cookie,
            service,
            org,
            user,
            admin,
            schema,
        }
    }
    pub(crate) async fn request(&self, method: &str, path: &str, body: Value) -> Reply {
        call(
            &self.app,
            method,
            path,
            &self.cookie,
            body,
            &[],
            method != "GET",
        )
        .await
    }
    pub(crate) async fn session_for(&self, org: Uuid, role: &str) -> (Uuid, String) {
        use sha2::{Digest, Sha256};
        let id = Uuid::new_v4();
        let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        sqlx::query("WITH u AS (
            INSERT INTO auth_users(id,name,email,password_hash) VALUES($1,'Load user',$2,'unused') RETURNING id
        ), m AS (
            INSERT INTO auth_members(organization_id,user_id,role) SELECT $3,id,$5 FROM u RETURNING user_id
        ) INSERT INTO auth_sessions(id,token_hash,user_id,active_organization_id,user_agent,ip_address)
          SELECT gen_random_uuid(),$4,user_id,$3,'load','127.0.0.1' FROM m")
          .bind(id).bind(format!("{id}@example.invalid")).bind(org).bind(hex::encode(Sha256::digest(token.as_bytes()))).bind(role).execute(&self.state.pool).await.unwrap();
        (id, format!("{}={token}", self.state.auth.cookie_name))
    }
    /// Add twenty service records per project without starting containers.
    pub(crate) async fn seed_projects(&self, projects: i32) -> Vec<Uuid> {
        self.seed_projects_in(self.org, projects).await
    }
    pub(crate) async fn seed_projects_in(&self, org: Uuid, projects: i32) -> Vec<Uuid> {
        sqlx::query_scalar(
            "WITH p AS (
                INSERT INTO projects(id,name,organization_id)
                SELECT gen_random_uuid(),'load-'||i,$1 FROM generate_series(1,$2::int) i RETURNING id
             ), e AS (
                INSERT INTO environments(id,name,project_id) SELECT gen_random_uuid(),'production',id FROM p RETURNING id
             )
             INSERT INTO applications(id,environment_id,name,image,container_port)
             SELECT gen_random_uuid(),e.id,'app-'||n,'demo',80 FROM e CROSS JOIN generate_series(1,20) n RETURNING id"
        ).bind(org).bind(projects).fetch_all(&self.state.pool).await.unwrap()
    }

    pub(crate) async fn finish(self) {
        let environments: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM environments")
            .fetch_all(&self.state.pool)
            .await
            .unwrap_or_default();
        for env in environments {
            let name = services::database::network(env);
            if let Ok(info) = self.state.docker.inspect_network(&name, None).await
                && info.labels.as_ref().is_some_and(|l| {
                    l.get("io.ferrix.environment") == Some(&env.to_string())
                        && l.get("io.ferrix.managed").map(String::as_str) == Some("true")
                })
            {
                let _ = self.state.docker.remove_network(&name).await;
            }
        }
        self.state.pool.close().await;
        self.admin
            .execute(format!("DROP SCHEMA {} CASCADE", self.schema).as_str())
            .await
            .unwrap();
    }
}

// Deterministic scanner dependency for lifecycle tests. Production's binary uses
// the real Docker scanner; real scanner enforcement is exercised separately.
struct FixtureScanner;
impl crate::deployments::ImageScanner for FixtureScanner {
    fn inspect<'a>(
        &'a self,
        _state: &'a AppState,
        request: &'a crate::deployments::ScanRequest,
    ) -> futures_util::future::BoxFuture<'a, Result<Value, String>> {
        Box::pin(async move {
            Ok(
                json!({"SchemaVersion":2,"ArtifactType":"container_image","Metadata":{"ImageID":request.image_id},"Results":[]}),
            )
        })
    }
}
