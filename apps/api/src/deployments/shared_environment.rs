//! Explicit, non-recursive shared runtime references. Never passed as Docker build arguments.
use super::*;
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    revision: Uuid,
    environment: String,
}
fn purpose(scope: &str, id: Uuid) -> String {
    format!("shared-environment:{scope}:{id}")
}
fn open(
    state: &AppState,
    scope: &str,
    id: Uuid,
    cipher: Option<&[u8]>,
) -> Result<Vec<String>, ApiError> {
    let Some(cipher) = cipher else {
        return Ok(vec![]);
    };
    let bytes = crate::operations::crypt(state, &purpose(scope, id), cipher, false)?;
    serde_json::from_slice(&bytes).map_err(|_| internal())
}
pub(super) fn routes(state: AppState) -> Router<AppState> {
    Router::new()
        .route(
            "/projects/{id}/shared-environment",
            get(read_project).put(save_project),
        )
        .route(
            "/environments/{id}/shared-environment",
            get(read_environment).put(save_environment),
        )
        .route_layer(axum::middleware::from_fn_with_state(
            state,
            crate::auth::sessions::protect,
        ))
}
async fn authorize(
    state: &AppState,
    id: &Identity,
    resource: Uuid,
    scope: &str,
) -> Result<(), ApiError> {
    id.manager()?;
    if scope == "project" {
        crate::auth::permissions::project(state, id, resource).await
    } else {
        environment_access(state, id, resource).await
    }
}
async fn read(
    state: AppState,
    id: Identity,
    resource: Uuid,
    scope: &str,
) -> Result<Json<Value>, ApiError> {
    authorize(&state, &id, resource, scope).await?;
    let table = if scope == "project" {
        "projects"
    } else {
        "environments"
    };
    let (revision, cipher): (Uuid, Option<Vec<u8>>) = sqlx::query_as(&format!(
        "SELECT shared_env_revision,shared_env_cipher FROM {table} WHERE id=$1"
    ))
    .bind(resource)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(
        json!({"revision":revision,"environment":open(&state,scope,resource,cipher.as_deref())?.join("\n")}),
    ))
}
async fn save(
    state: AppState,
    id: Identity,
    resource: Uuid,
    scope: &str,
    input: Save,
) -> Result<Json<Value>, ApiError> {
    authorize(&state, &id, resource, scope).await?;
    let values = parse_environment(&input.environment)?;
    if values.iter().any(|value| value.contains("${{")) {
        return Err(invalid(
            "Put shared variable references in service values, not inside shared values.",
        ));
    }
    let plain = serde_json::to_vec(&values).map_err(|_| internal())?;
    let cipher = crate::operations::crypt(&state, &purpose(scope, resource), &plain, true)?;
    let revision = Uuid::new_v4();
    let table = if scope == "project" {
        "projects"
    } else {
        "environments"
    };
    let mut tx = state.pool.begin().await?;
    let changed = sqlx::query(&format!("UPDATE {table} SET shared_env_cipher=$1,shared_env_revision=$2 WHERE id=$3 AND shared_env_revision=$4"))
        .bind(cipher).bind(revision).bind(resource).bind(input.revision).execute(&mut *tx).await?.rows_affected();
    if changed != 1 {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Shared variables changed. Reload before saving.",
        ));
    }
    sqlx::query("INSERT INTO auth_audit(id,user_id,organization_id,action,target_id) VALUES($1,$2,$3,$4,$5)")
        .bind(Uuid::new_v4()).bind(id.user_id).bind(id.organization_id).bind(format!("{scope}.shared_environment.updated")).bind(resource).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"revision":revision})))
}
async fn read_project(
    State(state): State<AppState>,
    id: Identity,
    Path(resource): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    read(state, id, resource, "project").await
}
async fn read_environment(
    State(state): State<AppState>,
    id: Identity,
    Path(resource): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    read(state, id, resource, "environment").await
}
async fn save_project(
    State(state): State<AppState>,
    id: Identity,
    Path(resource): Path<Uuid>,
    Json(input): Json<Save>,
) -> Result<Json<Value>, ApiError> {
    save(state, id, resource, "project", input).await
}
async fn save_environment(
    State(state): State<AppState>,
    id: Identity,
    Path(resource): Path<Uuid>,
    Json(input): Json<Save>,
) -> Result<Json<Value>, ApiError> {
    save(state, id, resource, "environment", input).await
}

fn resolve(
    values: &[String],
    project: &[String],
    environment: &[String],
) -> Result<(Vec<String>, bool, bool), ApiError> {
    let map = |values: &[String]| -> HashMap<String, String> {
        values
            .iter()
            .filter_map(|s| s.split_once('=').map(|(k, v)| (k.into(), v.into())))
            .collect()
    };
    let project = map(project);
    let environment = map(environment);
    let mut used_project = false;
    let mut used_environment = false;
    let mut resolved = Vec::new();
    for line in values {
        let (key, mut rest) = line.split_once('=').ok_or_else(internal)?;
        let mut value = String::new();
        while let Some(start) = rest.find("${{") {
            value.push_str(&rest[..start]);
            let tail = &rest[start + 3..];
            let end=tail.find("}}").ok_or_else(||invalid("Invalid shared variable reference. Use ${{project.KEY}} or ${{environment.KEY}}."))?;
            let reference = tail[..end].trim();
            let (scope, key) = reference.split_once('.').ok_or_else(|| {
                invalid("Use project.KEY or environment.KEY in shared references.")
            })?;
            if key.is_empty()
                || !key.bytes().enumerate().all(|(i, b)| {
                    b == b'_' || b.is_ascii_alphabetic() || (i > 0 && b.is_ascii_digit())
                })
            {
                return Err(invalid("Invalid shared variable reference key."));
            }
            let source = match scope {
                "project" => {
                    used_project = true;
                    &project
                }
                "environment" => {
                    used_environment = true;
                    &environment
                }
                _ => return Err(invalid("Unknown shared variable scope.")),
            };
            value.push_str(source.get(key).ok_or_else(||invalid("A referenced shared variable is missing. Ask an organization manager to configure it."))?);
            if value.len() > 16384 {
                return Err(invalid("Resolved environment variables exceed 16 KiB."));
            }
            rest = &tail[end + 2..];
        }
        value.push_str(rest);
        resolved.push(format!("{key}={value}"));
    }
    let resolved = parse_environment(&resolved.join("\n"))?;
    Ok((resolved, used_project, used_environment))
}
/// Called in the queue transaction; rollback/restores copy this resolved snapshot unchanged.
pub(super) async fn snapshot(
    state: &AppState,
    conn: &mut sqlx::PgConnection,
    app: Uuid,
    deployment: Uuid,
) -> Result<(), ApiError> {
    type Row = (
        Uuid,
        Uuid,
        Uuid,
        Uuid,
        Option<Vec<u8>>,
        Option<Vec<u8>>,
        Option<Vec<u8>>,
    );
    let row:Option<Row>=sqlx::query_as("SELECT p.id,e.id,p.shared_env_revision,e.shared_env_revision,p.shared_env_cipher,e.shared_env_cipher,d.env_cipher FROM deployments d JOIN applications a ON a.id=d.application_id JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id WHERE d.id=$1 AND a.id=$2 AND a.service_kind='application'")
        .bind(deployment).bind(app).fetch_optional(&mut *conn).await?;
    // Managed databases keep their Ferrix-generated initialization environment.
    let Some((project, environment, pr, er, pc, ec, raw)) = row else {
        return Ok(());
    };
    let raw = decrypt(state, app, raw.as_deref())?;
    let (values, p, e) = resolve(
        &raw,
        &open(state, "project", project, pc.as_deref())?,
        &open(state, "environment", environment, ec.as_deref())?,
    )?;
    sqlx::query("UPDATE deployments SET resolved_env_cipher=$1,shared_project_revision=$2,shared_environment_revision=$3 WHERE id=$4 AND application_id=$5")
        .bind(encrypt(state,app,&values)?).bind(p.then_some(pr)).bind(e.then_some(er)).bind(deployment).bind(app).execute(conn).await?;
    Ok(())
}
#[cfg(test)]
mod tests;
