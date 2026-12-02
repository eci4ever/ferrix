use crate::{ApiError, AppState, auth::Identity};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
pub(crate) struct Filters {
    #[serde(default)]
    page: u32,
    #[serde(default)]
    q: String,
}

pub(crate) async fn get(
    State(state): State<AppState>,
    identity: Identity,
    Path(section): Path<String>,
    Query(filters): Query<Filters>,
) -> Result<Json<Value>, ApiError> {
    identity.admin()?;
    let source = match section.as_str() {
        "services" => {
            "SELECT a.id, a.id AS service_id, COALESCE((SELECT d.status FROM deployments d WHERE d.application_id = a.id ORDER BY d.created_at DESC, d.id DESC LIMIT 1), 'not deployed') AS status, a.created_at, a.service_kind AS detail FROM applications a"
        }
        "backups" => {
            "SELECT id, application_id AS service_id, status, created_at, NULL::text AS detail FROM database_jobs WHERE operation = 'backup'"
        }
        "domains" => {
            "SELECT id, application_id AS service_id, tls_status AS status, created_at, hostname AS detail FROM application_domains"
        }
        "deployments" => {
            "SELECT id, application_id AS service_id, status, created_at, NULL::text AS detail FROM deployments"
        }
        _ => {
            return Err(ApiError(
                StatusCode::NOT_FOUND,
                "Overview section not found.",
            ));
        }
    };
    let query = format!(
        r#"
        WITH visible AS MATERIALIZED (
            SELECT r.id, r.status, r.created_at, r.detail, a.name AS service,
                   e.name AS environment, p.name AS project, o.name AS organization
            FROM ({source}) r
            JOIN applications a ON a.id = r.service_id
            JOIN environments e ON e.id = a.environment_id
            JOIN projects p ON p.id = e.project_id
            JOIN auth_organizations o ON o.id = p.organization_id
            WHERE strpos(lower(concat_ws(' ', o.name, p.name, e.name, a.name, r.detail, r.status)), lower($1)) > 0
        )
        SELECT json_build_object(
            'total', (SELECT count(*) FROM visible),
            'items', COALESCE((SELECT json_agg(row_to_json(item)) FROM (
                SELECT * FROM visible ORDER BY created_at DESC, id DESC LIMIT 25 OFFSET $2
            ) item), '[]'::json)
        )
    "#
    );
    let q: String = filters.q.trim().chars().take(120).collect();
    let result: sqlx::types::Json<Value> = sqlx::query_scalar(&query)
        .bind(q)
        .bind(i64::from(filters.page) * 25)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(result.0))
}
