//! Organization-scoped pull credentials. Never used for builds, helpers or image scanning.
use super::*;
use bollard::auth::DockerCredentials;

#[derive(Serialize, sqlx::FromRow)]
struct Registry {
    id: Uuid,
    name: String,
    server: String,
    revision: Uuid,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    name: String,
    server: String,
    username: String,
    password: String,
    revision: Option<Uuid>,
}
#[derive(Serialize, Deserialize)]
struct Credential {
    username: String,
    password: String,
}
fn purpose(org: Uuid, registry: Uuid) -> String {
    format!("container-registry:{org}:{registry}")
}
// Require an authority, never a URL containing credentials or an arbitrary path.
fn server(value: &str) -> Result<String, ApiError> {
    let value = value
        .trim()
        .strip_prefix("https://")
        .unwrap_or(value.trim())
        .trim_end_matches('/');
    let value = if value == "index.docker.io/v1" {
        "docker.io"
    } else {
        value
    };
    if value.is_empty()
        || value.len() > 253
        || value.contains(['/', '@', '?', '#', '\\'])
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':'))
    {
        return Err(invalid(
            "Enter a registry hostname and optional port, using HTTPS.",
        ));
    }
    let url = url::Url::parse(&format!("https://{value}"))
        .map_err(|_| invalid("Invalid registry hostname or port."))?;
    let host = url
        .host_str()
        .ok_or_else(|| invalid("Invalid registry hostname."))?;
    if host.starts_with('.')
        || host.ends_with('.')
        || host.split('.').any(|part| {
            part.is_empty()
                || part.starts_with('-')
                || part.ends_with('-')
                || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err(invalid("Invalid registry hostname."));
    }
    let host = match host {
        "index.docker.io" | "registry-1.docker.io" => "docker.io",
        host => host,
    };
    Ok(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    })
}
fn image_server(image: &str) -> Result<String, ApiError> {
    let Some((first, _)) = image.split_once('/') else {
        return Ok("docker.io".into());
    };
    // Docker treats an uppercase first component as a registry domain, even without dots.
    if first.contains(['.', ':'])
        || first == "localhost"
        || first.bytes().any(|b| b.is_ascii_uppercase())
    {
        server(first)
    } else {
        Ok("docker.io".into())
    }
}
fn matches_image(registry: &str, image: &str) -> Result<(), ApiError> {
    if image_server(image)? != registry {
        return Err(invalid(
            "The selected registry does not match the image hostname. Change the image or registry connection.",
        ));
    }
    Ok(())
}
pub(super) fn routes(state: AppState) -> Router<AppState> {
    Router::new()
        .route("/registries", get(list).post(create))
        .route(
            "/registries/{id}",
            axum::routing::put(update).delete(remove),
        )
        .route("/services/{id}/registry", get(binding).put(bind_registry))
        .route_layer(axum::middleware::from_fn_with_state(
            state,
            crate::auth::sessions::protect,
        ))
}
async fn list(
    State(state): State<AppState>,
    id: Identity,
) -> Result<Json<Vec<Registry>>, ApiError> {
    id.manager()?;
    Ok(Json(sqlx::query_as("SELECT id,name,server,revision FROM container_registries WHERE organization_id=$1 ORDER BY name,id").bind(id.organization_id).fetch_all(&state.pool).await?))
}
async fn audit(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    id: &Identity,
    action: &str,
    target: Uuid,
) -> Result<(), ApiError> {
    sqlx::query("INSERT INTO auth_audit(id,user_id,organization_id,action,target_id) VALUES($1,$2,$3,$4,$5)")
        .bind(Uuid::new_v4()).bind(id.user_id).bind(id.organization_id).bind(action).bind(target).execute(&mut **tx).await?;
    Ok(())
}
fn validate(input: &Save) -> Result<(), ApiError> {
    if input.name.trim().is_empty()
        || input.name.len() > 80
        || input.name.chars().any(char::is_control)
        || input.username.len() > 256
        || input.password.len() > 4096
        || input.username.chars().any(char::is_control)
        || input.password.chars().any(char::is_control)
    {
        return Err(invalid(
            "Enter a name up to 80 characters and valid registry credentials.",
        ));
    }
    Ok(())
}
async fn create(
    State(state): State<AppState>,
    id: Identity,
    Json(input): Json<Save>,
) -> Result<Json<Registry>, ApiError> {
    save(state, id, None, input).await
}
async fn update(
    State(state): State<AppState>,
    id: Identity,
    Path(registry): Path<Uuid>,
    Json(input): Json<Save>,
) -> Result<Json<Registry>, ApiError> {
    save(state, id, Some(registry), input).await
}
async fn save(
    state: AppState,
    id: Identity,
    registry: Option<Uuid>,
    input: Save,
) -> Result<Json<Registry>, ApiError> {
    id.manager()?;
    id.fresh()?;
    validate(&input)?;
    let host = server(&input.server)?;
    let mut tx = state.pool.begin().await?;
    let updating = registry.is_some();
    let registry = registry.unwrap_or_else(Uuid::new_v4);
    let mut credential = if updating {
        let (saved_host, revision, cipher): (String,Uuid,Vec<u8>)=sqlx::query_as("SELECT server,revision,credential_cipher FROM container_registries WHERE id=$1 AND organization_id=$2 FOR UPDATE").bind(registry).bind(id.organization_id).fetch_optional(&mut *tx).await?.ok_or_else(missing)?;
        if saved_host != host || Some(revision) != input.revision {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "Registry changed. Reload before saving. The registry hostname cannot be changed.",
            ));
        }
        serde_json::from_slice::<Credential>(&crate::operations::crypt(
            &state,
            &purpose(id.organization_id, registry),
            &cipher,
            false,
        )?)
        .map_err(|_| internal())?
    } else {
        Credential {
            username: String::new(),
            password: String::new(),
        }
    };
    if !input.username.is_empty() {
        credential.username = input.username;
    }
    if !input.password.is_empty() {
        credential.password = input.password;
    }
    if credential.username.trim().is_empty() || credential.password.is_empty() {
        return Err(invalid(
            "Username and password or access token are required.",
        ));
    }
    let cipher = crate::operations::crypt(
        &state,
        &purpose(id.organization_id, registry),
        &serde_json::to_vec(&credential).map_err(|_| internal())?,
        true,
    )?;
    let revision = Uuid::new_v4();
    sqlx::query("INSERT INTO container_registries(id,organization_id,name,server,credential_cipher,revision) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,credential_cipher=EXCLUDED.credential_cipher,revision=EXCLUDED.revision,updated_at=now()")
        .bind(registry).bind(id.organization_id).bind(input.name.trim()).bind(&host).bind(cipher).bind(revision).execute(&mut *tx).await.map_err(|error| {
            if error.as_database_error().is_some_and(|error| error.is_unique_violation()) {
                ApiError(StatusCode::CONFLICT, "A registry connection with this name already exists in this organization.")
            } else { error.into() }
        })?;
    audit(
        &mut tx,
        &id,
        if updating {
            "registry.updated"
        } else {
            "registry.created"
        },
        registry,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(Registry {
        id: registry,
        name: input.name.trim().to_owned(),
        server: host,
        revision,
    }))
}
async fn remove(
    State(state): State<AppState>,
    id: Identity,
    Path(registry): Path<Uuid>,
) -> Result<StatusCode, ApiError> {
    id.manager()?;
    id.fresh()?;
    let mut tx = state.pool.begin().await?;
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM container_registries WHERE id=$1 AND organization_id=$2 FOR UPDATE",
    )
    .bind(registry)
    .bind(id.organization_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(missing)?;
    let used:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM applications WHERE registry_id=$1) OR EXISTS(SELECT 1 FROM deployments WHERE registry_id=$1 AND status IN ('queued','running'))").bind(registry).fetch_one(&mut *tx).await?;
    if used {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Detach this registry from services and wait for active deployments before deleting it.",
        ));
    }
    sqlx::query("DELETE FROM container_registries WHERE id=$1")
        .bind(registry)
        .execute(&mut *tx)
        .await?;
    audit(&mut tx, &id, "registry.deleted", registry).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn binding(
    State(state): State<AppState>,
    id: Identity,
    Path(app): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    crate::auth::permissions::developer(&state, &id, app).await?;
    if app_access(&state, &id, app).await?.kind != "application" {
        return Err(missing());
    }
    let registry:Option<Registry>=sqlx::query_as("SELECT r.id,r.name,r.server,r.revision FROM container_registries r JOIN applications a ON a.registry_id=r.id WHERE a.id=$1 AND r.organization_id=$2").bind(app).bind(id.organization_id).fetch_optional(&state.pool).await?;
    Ok(Json(
        json!({"registry":registry,"can_manage":crate::auth::permissions::manager(&id)}),
    ))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    registry_id: Option<Uuid>,
}
async fn bind_registry(
    State(state): State<AppState>,
    id: Identity,
    Path(app): Path<Uuid>,
    Json(input): Json<Binding>,
) -> Result<StatusCode, ApiError> {
    id.manager()?;
    id.fresh()?;
    if app_access(&state, &id, app).await?.kind != "application" {
        return Err(missing());
    }
    let mut tx = state.pool.begin().await?;
    // Lock the connection before the application, matching deletion's lock order.
    let host = if let Some(registry) = input.registry_id {
        Some(sqlx::query_scalar::<_,String>("SELECT server FROM container_registries WHERE id=$1 AND organization_id=$2 FOR SHARE").bind(registry).bind(id.organization_id).fetch_optional(&mut *tx).await?.ok_or_else(missing)?)
    } else {
        None
    };
    let image: String = sqlx::query_scalar("SELECT image FROM applications WHERE id=$1 FOR UPDATE")
        .bind(app)
        .fetch_one(&mut *tx)
        .await?;
    if let Some(host) = host {
        matches_image(&host, &image)?;
    }
    sqlx::query("UPDATE applications SET registry_id=$1,updated_at=now() WHERE id=$2")
        .bind(input.registry_id)
        .bind(app)
        .execute(&mut *tx)
        .await?;
    audit(&mut tx, &id, "service.registry.updated", app).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
pub(super) async fn snapshot(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    app: Uuid,
    deployment: Uuid,
) -> Result<(), ApiError> {
    let row:Option<(Uuid,String,String)>=sqlx::query_as("SELECT r.id,r.server,d.image FROM deployments d JOIN applications a ON a.id=d.application_id JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id JOIN container_registries r ON r.id=a.registry_id AND r.organization_id=p.organization_id WHERE d.id=$1 AND a.id=$2 AND d.service_kind='application' AND d.source_cipher IS NULL AND d.source_upload_id IS NULL AND d.pinned_image_id IS NULL FOR SHARE OF r").bind(deployment).bind(app).fetch_optional(&mut **tx).await?;
    if let Some((registry, host, image)) = row {
        matches_image(&host, &image)?;
        sqlx::query("UPDATE deployments SET registry_id=$1 WHERE id=$2")
            .bind(registry)
            .bind(deployment)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}
pub(super) async fn credentials(
    state: &AppState,
    org: Uuid,
    registry: Option<Uuid>,
    image: &str,
) -> Result<Option<DockerCredentials>, ApiError> {
    let Some(registry) = registry else {
        return Ok(None);
    };
    let (host,cipher):(String,Vec<u8>)=sqlx::query_as("SELECT server,credential_cipher FROM container_registries WHERE id=$1 AND organization_id=$2").bind(registry).bind(org).fetch_optional(&state.pool).await?.ok_or_else(missing)?;
    matches_image(&host, image)?;
    let credential: Credential = serde_json::from_slice(&crate::operations::crypt(
        state,
        &purpose(org, registry),
        &cipher,
        false,
    )?)
    .map_err(|_| internal())?;
    Ok(Some(DockerCredentials {
        username: Some(credential.username),
        password: Some(credential.password),
        serveraddress: Some(if host == "docker.io" {
            "https://index.docker.io/v1/".into()
        } else {
            host
        }),
        ..Default::default()
    }))
}
// This is the only authenticated Docker operation: the selected Application image pull.
pub(super) async fn pull(
    state: &AppState,
    org: Uuid,
    registry: Option<Uuid>,
    image: &str,
) -> Result<bollard::models::ImageInspect, String> {
    use futures_util::StreamExt;
    let auth = credentials(state, org, registry, image).await.map_err(
        |_| "Could not load registry credentials. Check the connection and image hostname.",
    )?;
    let options = bollard::query_parameters::CreateImageOptionsBuilder::default()
        .from_image(image)
        .build();
    let mut stream = state.docker.create_image(Some(options), None, auth);
    while let Some(event) = stream.next().await {
        let event = event.map_err(
            |_| "Could not pull image. Check the image, registry connection and pull permissions.",
        )?;
        if event.error_detail.is_some() {
            return Err("The registry could not provide this image. Check its name, tag and pull permissions.".into());
        }
    }
    state
        .docker
        .inspect_image(image)
        .await
        .map_err(|_| "Could not inspect the pulled image.".into())
}
#[cfg(test)]
mod tests;
