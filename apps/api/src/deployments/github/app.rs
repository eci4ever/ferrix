//! Organization-scoped GitHub Apps. Only encrypted long-lived App keys are stored;
//! installation tokens are generated on demand and never persisted in job snapshots.
use super::*;
use axum::extract::Query;
use axum::response::Redirect;
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use reqwest::Method;

#[derive(Serialize, Deserialize)]
struct Credentials {
    app_id: i64,
    private_key: String,
    webhook_secret: String,
}
#[derive(sqlx::FromRow)]
struct Connection {
    id: Uuid,
    organization_id: Uuid,
    app_id: i64,
    slug: String,
    installation_id: Option<i64>,
    credentials_cipher: Vec<u8>,
}
pub(super) struct GithubApi {
    base: String,
    client: reqwest::Client,
}
impl GithubApi {
    pub(super) fn new() -> Result<Self, ApiError> {
        Ok(Self {
            base: "https://api.github.com".into(),
            client: reqwest::Client::builder()
                .user_agent("Ferrix GitHub App")
                .timeout(Duration::from_secs(20))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| internal())?,
        })
    }
    async fn call(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> Result<Value, ApiError> {
        let mut req = self
            .client
            .request(method, format!("{}{path}", self.base))
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2026-03-10");
        if let Some(token) = token {
            req = req.bearer_auth(token);
        }
        if let Some(body) = body {
            req = req.json(&body);
        }
        let mut response = req
            .send()
            .await
            .map_err(|_| invalid("Could not contact GitHub. Try again."))?;
        if !response.status().is_success() {
            return Err(invalid(
                "GitHub denied this operation. Check the App installation and repository access.",
            ));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| internal())? {
            if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
                return Err(invalid("GitHub response is too large."));
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes).map_err(|_| invalid("Invalid response from GitHub."))
    }
}
fn jwt(credentials: &Credentials) -> Result<String, ApiError> {
    let now = Utc::now().timestamp();
    let key = EncodingKey::from_rsa_pem(credentials.private_key.as_bytes())
        .map_err(|_| invalid("The GitHub App private key is invalid."))?;
    jsonwebtoken::encode(
        &Header::new(Algorithm::RS256),
        &json!({"iat":now-60,"exp":now+540,"iss":credentials.app_id.to_string()}),
        &key,
    )
    .map_err(|_| internal())
}
async fn connection(state: &AppState, id: Uuid) -> Result<Connection, ApiError> {
    sqlx::query_as("SELECT id,organization_id,app_id,slug,installation_id,credentials_cipher FROM github_app_connections WHERE id=$1").bind(id).fetch_optional(&state.pool).await?.ok_or_else(||invalid("GitHub App connection is unavailable. Reconnect or choose another source."))
}
async fn scoped(
    state: &AppState,
    id: &Identity,
    service: Uuid,
    conn: Uuid,
) -> Result<Connection, ApiError> {
    access(state, id, service).await?;
    id.manager()?;
    let row = connection(state, conn).await?;
    if row.organization_id != id.organization_id {
        return Err(missing());
    }
    Ok(row)
}
fn credentials(state: &AppState, row: &Connection) -> Result<Credentials, ApiError> {
    open(state, row.id, "app-credentials", &row.credentials_cipher)
}
async fn token(
    api: &GithubApi,
    state: &AppState,
    row: &Connection,
    repo: Option<&str>,
) -> Result<String, ApiError> {
    let install = row
        .installation_id
        .ok_or_else(|| invalid("Install this GitHub App first."))?;
    let jwt = jwt(&credentials(state, row)?)?;
    let mut body = json!({"permissions":{"contents":"read","metadata":"read"}});
    if let Some(repo) = repo {
        let repo = repository(repo)?;
        let assigned = api
            .call(
                Method::GET,
                &format!("/repos/{repo}/installation"),
                Some(&jwt),
                None,
            )
            .await?;
        if assigned["id"].as_i64() != Some(install) {
            return Err(invalid("Repository is not available to this installation."));
        }
        body["repositories"] = json!([repo.split_once('/').unwrap().1]);
    }
    let value = api
        .call(
            Method::POST,
            &format!("/app/installations/{install}/access_tokens"),
            Some(&jwt),
            Some(body),
        )
        .await?;
    value["token"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 8192 && s.bytes().all(|b| b.is_ascii_graphic()))
        .map(str::to_owned)
        .ok_or_else(internal)
}
pub(super) async fn authorize_source(
    state: &AppState,
    service: Uuid,
    source: Source,
) -> Result<Source, ApiError> {
    authorize_source_with_api(state, service, source, &GithubApi::new()?).await
}
async fn authorize_source_with_api(
    state: &AppState,
    service: Uuid,
    mut source: Source,
    api: &GithubApi,
) -> Result<Source, ApiError> {
    if let Some(id) = source.connection_id {
        let row = connection(state, id).await?;
        let org:Uuid=sqlx::query_scalar("SELECT p.organization_id FROM applications a JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id WHERE a.id=$1").bind(service).fetch_one(&state.pool).await?;
        if org != row.organization_id {
            return Err(missing());
        }
        source.token = Some(token(api, state, &row, Some(&source.repository)).await?);
    }
    Ok(source)
}
pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/services/{id}/github-apps", get(list))
        .route("/services/{id}/github-apps/connect", post(connect))
        .route(
            "/services/{id}/github-apps/{connection}/install",
            post(install),
        )
        .route(
            "/services/{id}/github-apps/{connection}/disconnect",
            post(disconnect),
        )
        .route(
            "/services/{id}/github-apps/{connection}/repositories",
            get(repositories),
        )
        .route(
            "/services/{id}/github-apps/{connection}/branches",
            get(branches),
        )
        .route("/github-app/callback", get(callback))
}
async fn list(
    State(state): State<AppState>,
    id: Identity,
    Path(service): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    access(&state, &id, service).await?;
    id.manager()?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT json_build_object('id',id,'slug',slug,'installed',installation_id IS NOT NULL,'account',account_login)::jsonb FROM github_app_connections WHERE organization_id=$1 ORDER BY created_at DESC,id LIMIT 100").bind(id.organization_id).fetch_all(&state.pool).await?;
    Ok(Json(json!({"items":rows})))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Connect {
    #[serde(default)]
    organization: String,
}
fn github_owner(value: &str) -> Result<&str, ApiError> {
    if value.len() > 39
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err(invalid("Use a valid GitHub organization name."));
    }
    Ok(value)
}
fn manifest(origin: &str, connection: Uuid) -> Result<Value, ApiError> {
    let url = url::Url::parse(origin).map_err(|_| internal())?;
    if url.scheme() != "https"
        || matches!(
            url.host_str(),
            None | Some("localhost" | "127.0.0.1" | "[::1]")
        )
    {
        return Err(invalid(
            "Connect GitHub requires a public HTTPS Ferrix address. Configure FERRIX_AUTH_ORIGIN and use HTTPS or a tunnel.",
        ));
    }
    Ok(
        json!({"name":format!("Ferrix-{}",&connection.simple().to_string()[..12]),"url":origin,"redirect_url":format!("{origin}/api/v1/github-app/callback"),"setup_url":format!("{origin}/api/v1/github-app/callback"),"setup_on_update":true,"request_oauth_on_install":false,"public":false,"hook_attributes":{"url":format!("{origin}/api/v1/webhooks/github-app/{connection}"),"active":true},"default_permissions":{"contents":"read","metadata":"read","pull_requests":"read"},"default_events":["push","pull_request"]}),
    )
}
async fn flow(
    state: &AppState,
    id: &Identity,
    service: Uuid,
    conn: Uuid,
    phase: &str,
) -> Result<String, ApiError> {
    let random = crate::auth::token();
    let mut tx = state.pool.begin().await?;
    crate::auth::authorize_git_provider(&mut tx, id).await?;
    // Recheck service organization under the same administrative gate.
    let org:Uuid=sqlx::query_scalar("SELECT p.organization_id FROM applications a JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id WHERE a.id=$1").bind(service).fetch_one(&mut *tx).await?;
    if org != id.organization_id {
        return Err(missing());
    }
    sqlx::query("DELETE FROM github_app_flows WHERE expires_at<=now() OR (session_id=$1 AND application_id=$2)").bind(id.session_id).bind(service).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO github_app_flows(state_hash,session_id,user_id,organization_id,application_id,connection_id,phase) VALUES($1,$2,$3,$4,$5,$6,$7)").bind(crate::auth::digest(&random)).bind(id.session_id).bind(id.user_id).bind(id.organization_id).bind(service).bind(conn).bind(phase).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(random)
}
async fn connect(
    State(state): State<AppState>,
    id: Identity,
    Path(service): Path<Uuid>,
    Json(input): Json<Connect>,
) -> Result<Json<Value>, ApiError> {
    access(&state, &id, service).await?;
    id.manager()?;
    crate::auth::accounts::throttle(
        &state.pool,
        &format!("github-app-connect:{}", id.user_id),
        10,
    )
    .await?;
    let org = github_owner(input.organization.trim())?;
    let conn = Uuid::new_v4();
    let manifest = manifest(&state.auth.origin, conn)?;
    let random = flow(&state, &id, service, conn, "manifest").await?;
    let path = if org.is_empty() {
        "settings/apps/new".into()
    } else {
        format!("organizations/{org}/settings/apps/new")
    };
    Ok(Json(
        json!({"url":format!("https://github.com/{path}?state={random}"),"manifest":manifest}),
    ))
}
async fn install(
    State(state): State<AppState>,
    id: Identity,
    Path((service, conn)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    let row = scoped(&state, &id, service, conn).await?;
    let random = flow(&state, &id, service, conn, "install").await?;
    Ok(Json(
        json!({"url":format!("https://github.com/apps/{}/installations/new?state={random}",row.slug)}),
    ))
}
#[derive(Deserialize)]
struct Callback {
    state: String,
    code: Option<String>,
    installation_id: Option<i64>,
}
async fn callback(
    State(state): State<AppState>,
    id: Identity,
    Query(input): Query<Callback>,
) -> Result<impl axum::response::IntoResponse, ApiError> {
    let result = complete(&state, &id, input, &GithubApi::new()?).await?;
    Ok((
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        result,
    ))
}
async fn complete(
    state: &AppState,
    id: &Identity,
    input: Callback,
    api: &GithubApi,
) -> Result<Redirect, ApiError> {
    if input.state.len() != 64 || !input.state.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid("Invalid GitHub connection state."));
    }
    let mut tx = state.pool.begin().await?;
    crate::auth::authorize_git_provider(&mut tx, id).await?;
    let row:Option<(Uuid,Uuid,String)>=sqlx::query_as("DELETE FROM github_app_flows WHERE state_hash=$1 AND session_id=$2 AND user_id=$3 AND organization_id=$4 AND expires_at>now() RETURNING application_id,connection_id,phase").bind(crate::auth::digest(&input.state)).bind(id.session_id).bind(id.user_id).bind(id.organization_id).fetch_optional(&mut *tx).await?;
    let (service,conn,phase)=row.ok_or_else(||invalid("GitHub connection expired or was already used. Start Connect GitHub again in the original session and organization."))?;
    tx.commit().await?;
    access(state, id, service).await?;
    let (data, installation) = if phase == "manifest" {
        let code = input
            .code
            .filter(|c| {
                !c.is_empty()
                    && c.len() <= 256
                    && c.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            })
            .ok_or_else(|| invalid("Invalid GitHub manifest code."))?;
        let data = api
            .call(
                Method::POST,
                &format!("/app-manifests/{code}/conversions"),
                None,
                None,
            )
            .await?;
        let app_id = data["id"]
            .as_i64()
            .filter(|n| *n > 0)
            .ok_or_else(internal)?;
        let private_key = data["pem"].as_str().ok_or_else(internal)?.to_owned();
        let webhook_secret = data["webhook_secret"]
            .as_str()
            .filter(|s| s.len() >= 16)
            .ok_or_else(internal)?
            .to_owned();
        let slug = data["slug"]
            .as_str()
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 100
                    && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
            .ok_or_else(internal)?
            .to_owned();
        let credentials = Credentials {
            app_id,
            private_key,
            webhook_secret,
        };
        jwt(&credentials)?;
        (
            Some((
                app_id,
                slug,
                seal(state, conn, "app-credentials", &credentials)?,
            )),
            None,
        )
    } else {
        let row = scoped(state, id, service, conn).await?;
        let install = input
            .installation_id
            .filter(|n| *n > 0)
            .ok_or_else(|| invalid("GitHub did not return an installation."))?;
        let value = api
            .call(
                Method::GET,
                &format!("/app/installations/{install}"),
                Some(&jwt(&credentials(state, &row)?)?),
                None,
            )
            .await?;
        if value["app_id"].as_i64() != Some(row.app_id)
            || value["id"].as_i64() != Some(install)
            || !value["suspended_at"].is_null()
        {
            return Err(invalid(
                "Installation does not belong to this GitHub App or is suspended.",
            ));
        }
        let account = value["account"]["login"]
            .as_str()
            .filter(|s| s.len() <= 100)
            .ok_or_else(internal)?
            .to_owned();
        (None, Some((install, account)))
    };
    let mut tx = state.pool.begin().await?;
    crate::auth::authorize_git_provider(&mut tx, id).await?;
    if let Some((app_id, slug, cipher)) = data {
        sqlx::query("INSERT INTO github_app_connections(id,organization_id,app_id,slug,credentials_cipher) VALUES($1,$2,$3,$4,$5)").bind(conn).bind(id.organization_id).bind(app_id).bind(slug).bind(cipher).execute(&mut *tx).await?;
    } else if let Some((install, account)) = installation {
        let n=sqlx::query("UPDATE github_app_connections SET installation_id=$2,account_login=$3 WHERE id=$1 AND organization_id=$4").bind(conn).bind(install).bind(account).bind(id.organization_id).execute(&mut *tx).await?.rows_affected();
        if n != 1 {
            return Err(missing());
        }
    }
    crate::auth::audit_git_provider(
        &mut tx,
        id,
        if phase == "manifest" {
            "github_app.connected"
        } else {
            "github_app.installed"
        },
        conn,
    )
    .await?;
    let project:Uuid=sqlx::query_scalar("SELECT e.project_id FROM applications a JOIN environments e ON e.id=a.environment_id WHERE a.id=$1").bind(service).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(Redirect::to(&format!(
        "/projects/{project}/services/{service}?tab=source&github_app={conn}"
    )))
}
#[derive(Deserialize)]
struct Page {
    #[serde(default = "first_page")]
    page: u32,
    repository: Option<String>,
}
fn first_page() -> u32 {
    1
}
fn page(page: u32) -> Result<u32, ApiError> {
    if (1..=1000).contains(&page) {
        Ok(page)
    } else {
        Err(invalid("Invalid GitHub page."))
    }
}
async fn repositories(
    State(state): State<AppState>,
    id: Identity,
    Path((service, conn)): Path<(Uuid, Uuid)>,
    Query(input): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let row = scoped(&state, &id, service, conn).await?;
    let api = GithubApi::new()?;
    let token = token(&api, &state, &row, None).await?;
    let value = api
        .call(
            Method::GET,
            &format!(
                "/installation/repositories?per_page=100&page={}",
                page(input.page)?
            ),
            Some(&token),
            None,
        )
        .await?;
    let repos = value["repositories"].as_array().ok_or_else(internal)?;
    Ok(Json(
        json!({"items":repos.iter().map(|r|json!({"name":r["full_name"],"default_branch":r["default_branch"]})).collect::<Vec<_>>(),"has_more":repos.len()==100}),
    ))
}
async fn branches(
    State(state): State<AppState>,
    id: Identity,
    Path((service, conn)): Path<(Uuid, Uuid)>,
    Query(input): Query<Page>,
) -> Result<Json<Value>, ApiError> {
    let row = scoped(&state, &id, service, conn).await?;
    let repo = repository(input.repository.as_deref().unwrap_or(""))?;
    let api = GithubApi::new()?;
    let token = token(&api, &state, &row, Some(&repo)).await?;
    let rows = api
        .call(
            Method::GET,
            &format!(
                "/repos/{repo}/branches?per_page=100&page={}",
                page(input.page)?
            ),
            Some(&token),
            None,
        )
        .await?;
    let rows = rows.as_array().ok_or_else(internal)?;
    Ok(Json(
        json!({"items":rows.iter().map(|r|json!({"name":r["name"]})).collect::<Vec<_>>(),"has_more":rows.len()==100}),
    ))
}
async fn disconnect(
    State(state): State<AppState>,
    id: Identity,
    Path((service, conn)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode, ApiError> {
    scoped(&state, &id, service, conn).await?;
    let mut tx = state.pool.begin().await?;
    crate::auth::authorize_git_provider(&mut tx, &id).await?;
    sqlx::query("UPDATE application_git_sources SET enabled=false,auto_deploy=false,pending_delivery=NULL,pending_sha=NULL,pending_sender=NULL WHERE connection_id=$1").bind(conn).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM github_app_connections WHERE id=$1 AND organization_id=$2")
        .bind(conn)
        .bind(id.organization_id)
        .execute(&mut *tx)
        .await?;
    crate::auth::audit_git_provider(&mut tx, &id, "github_app.disconnected", conn).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
pub(super) async fn webhook(
    State(state): State<AppState>,
    Path(conn): Path<Uuid>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    if headers.contains_key(header::AUTHORIZATION) {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "Use the GitHub App webhook signature.",
        ));
    }
    let row = connection(&state, conn).await?;
    let credentials = credentials(&state, &row)?;
    if !header_one(&headers, "x-hub-signature-256")
        .is_some_and(|sig| verify(&credentials.webhook_secret, sig, &body))
    {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "Invalid GitHub App webhook signature.",
        ));
    }
    let payload: Value =
        serde_json::from_slice(&body).map_err(|_| invalid("Invalid GitHub event."))?;
    let event =
        header_one(&headers, "x-github-event").ok_or_else(|| invalid("Missing GitHub event."))?;
    if event == "ping" {
        return Ok(Json(json!({"status":"ready"})));
    }
    if event == "installation" && row.installation_id.is_none() {
        return Ok(Json(json!({"status":"ignored"})));
    }
    if payload["installation"]["id"].as_i64() != row.installation_id
        || row.installation_id.is_none()
    {
        return Err(ApiError(
            StatusCode::UNAUTHORIZED,
            "GitHub installation does not match this connection.",
        ));
    }
    if event == "installation" && matches!(payload["action"].as_str(), Some("deleted" | "suspend"))
    {
        let delivery = header_one(&headers, "x-github-delivery")
            .and_then(|v| Uuid::parse_str(v).ok())
            .ok_or_else(|| invalid("Use a valid GitHub delivery ID."))?;
        let mut tx = state.pool.begin().await?;
        let new=sqlx::query("INSERT INTO github_app_lifecycle_deliveries(connection_id,delivery_id) VALUES($1,$2) ON CONFLICT DO NOTHING").bind(conn).bind(delivery).execute(&mut *tx).await?.rows_affected();
        if new == 0 {
            return Ok(Json(json!({"status":"duplicate"})));
        }
        sqlx::query("UPDATE github_app_connections SET installation_id=NULL WHERE id=$1 AND installation_id=$2").bind(conn).bind(row.installation_id).execute(&mut *tx).await?;
        sqlx::query("UPDATE application_git_sources SET auto_deploy=false,pending_delivery=NULL,pending_sha=NULL,pending_sender=NULL,last_message='GitHub App installation was removed or suspended.' WHERE connection_id=$1").bind(conn).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO auth_audit(id,organization_id,action,target_id,actor_name) VALUES($1,$2,'github_app.installation_removed',$3,'GitHub App')").bind(Uuid::new_v4()).bind(row.organization_id).bind(conn).execute(&mut *tx).await?;
        tx.commit().await?;
        return Ok(Json(json!({"status":"disconnected"})));
    }
    if !matches!(event, "push" | "pull_request") {
        return Ok(Json(json!({"status":"ignored"})));
    }
    let apps: Vec<Uuid> = sqlx::query_scalar(
        "SELECT application_id FROM application_git_sources WHERE connection_id=$1 AND enabled ORDER BY application_id",
    )
    .bind(conn)
    .fetch_all(&state.pool)
    .await?;
    let mut accepted = 0;
    let mut failure = None;
    for service in apps {
        let result = super::receive(
            State(state.clone()),
            Path(service),
            headers.clone(),
            body.clone(),
            Some(conn),
        )
        .await;
        match result {
            Ok((StatusCode::ACCEPTED, _)) => accepted += 1,
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(%service, connection = %conn, status = %error.0, "GitHub App webhook recipient failed");
                failure = Some(error);
            }
        }
    }
    // Process every recipient before reporting a failure. Redelivery remains safe
    // because successful recipients retain their own delivery deduplication.
    if let Some(error) = failure {
        return Err(error);
    }
    Ok(Json(json!({"accepted":accepted})))
}

pub(super) async fn validate_binding(
    state: &AppState,
    id: &Identity,
    service: Uuid,
    conn: Uuid,
    repo: &str,
    api: &GithubApi,
) -> Result<(), ApiError> {
    let row = scoped(state, id, service, conn).await?;
    token(api, state, &row, Some(repo)).await?;
    Ok(())
}
pub(super) async fn webhook_secret(state: &AppState, conn: Uuid) -> Result<String, ApiError> {
    let row = connection(state, conn).await?;
    if row.installation_id.is_none() {
        return Err(invalid("GitHub App is not installed."));
    }
    Ok(credentials(state, &row)?.webhook_secret)
}

#[cfg(test)]
#[path = "app_tests.rs"]
mod tests;
