use crate::{ApiError, AppState, auth::Identity};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use bollard::query_parameters::ListContainersOptionsBuilder;
use serde::Deserialize;
use serde_json::Value;
use std::{collections::HashMap, time::Duration};
use uuid::Uuid;

#[derive(Deserialize)]
pub(crate) struct Filters {
    #[serde(default)]
    page: u32,
    #[serde(default)]
    q: String,
    organization: Option<Uuid>,
    #[serde(default)]
    status: String,
    runtime: Option<RuntimeFilter>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum RuntimeFilter {
    Running,
    Stopped,
    Failed,
}

impl RuntimeFilter {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Stopped => "stopped",
            Self::Failed => "failed",
        }
    }
}

const PAGE_SIZE: usize = 25;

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
    let runtime_filter = filters.runtime.filter(|_| section == "services");
    let offset = i64::from(filters.page) * PAGE_SIZE as i64;
    let query = format!(
        r#"
        WITH resources AS (
            SELECT r.id, r.status, r.created_at, r.detail, a.name AS service,
                   e.name AS environment, p.name AS project, o.name AS organization, o.id AS organization_id,
                   p.id AS project_id, e.id AS environment_id, a.active_container_id,
                   CASE WHEN $6 AND o.id = $7
                        AND ferrix_service_permission($8, $7, a.id) IS NOT NULL
                        THEN p.id END AS service_project_id
            FROM ({source}) r
            JOIN applications a ON a.id = r.service_id
            JOIN environments e ON e.id = a.environment_id
            JOIN projects p ON p.id = e.project_id
            JOIN auth_organizations o ON o.id = p.organization_id
        ), visible AS MATERIALIZED (
            SELECT * FROM resources r
            WHERE ($3::uuid IS NULL OR r.organization_id = $3)
              AND ($4 = '' OR r.status = $4)
              AND strpos(lower(concat_ws(' ', r.organization, r.project, r.environment, r.service, r.detail, r.status)), lower($1)) > 0
        )
        SELECT json_build_object(
            'organizations', (SELECT COALESCE(json_agg(json_build_object('value', id, 'label', name) ORDER BY name, id), '[]'::json) FROM auth_organizations),
            'statuses', (SELECT COALESCE(json_agg(status ORDER BY status), '[]'::json) FROM (SELECT DISTINCT status FROM resources) statuses),
            'total', (SELECT count(*) FROM visible),
            'items', COALESCE((SELECT json_agg(row_to_json(item)) FROM (
                SELECT * FROM visible ORDER BY created_at DESC, id DESC LIMIT $5 OFFSET $2
            ) item), '[]'::json)
        )
    "#
    );
    let q: String = filters.q.trim().chars().take(120).collect();
    let mut result: sqlx::types::Json<Value> = sqlx::query_scalar(&query)
        .bind(q)
        .bind(if runtime_filter.is_some() { 0 } else { offset })
        .bind(filters.organization)
        .bind(filters.status)
        .bind(runtime_filter.is_none().then_some(PAGE_SIZE as i64))
        .bind(section == "services")
        .bind(identity.organization_id)
        .bind(identity.user_id)
        .fetch_one(&state.pool)
        .await?;
    let mut runtime_total = None;
    if let Some(items) = result.0["items"].as_array_mut() {
        if section == "services" {
            let available = attach_runtime(&state, items).await;
            if let Some(filter) = runtime_filter {
                if !available {
                    return Err(ApiError(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "Docker runtime is unavailable. Try again when Docker is reachable.",
                    ));
                }
                // Apply the live status to all SQL matches before counting and taking the page.
                items.retain(|item| item["runtime"] == filter.as_str());
                runtime_total = Some(items.len());
                *items = std::mem::take(items)
                    .into_iter()
                    .skip(usize::try_from(offset).unwrap_or(usize::MAX))
                    .take(PAGE_SIZE)
                    .collect();
            }
        }
        for item in items {
            if let Some(fields) = item.as_object_mut() {
                if fields.get("service_project_id").is_some_and(Value::is_null) {
                    fields.remove("service_project_id");
                }
                for field in [
                    "organization_id",
                    "project_id",
                    "environment_id",
                    "active_container_id",
                ] {
                    fields.remove(field);
                }
            }
        }
    }
    if let Some(total) = runtime_total {
        result.0["total"] = Value::from(total);
    }
    Ok(Json(result.0))
}

async fn attach_runtime(state: &AppState, items: &mut [Value]) -> bool {
    let ids: Vec<String> = items
        .iter()
        .filter_map(|item| {
            item["active_container_id"]
                .as_str()
                .filter(|id| !id.is_empty())
                .map(str::to_owned)
        })
        .collect();
    let inventory = if ids.is_empty() {
        Some(Vec::new())
    } else {
        // A single managed inventory request avoids Docker URL limits for large result sets.
        let mut filters = HashMap::from([("label", vec!["io.ferrix.managed=true".to_owned()])]);
        if ids.len() <= PAGE_SIZE {
            filters.insert("id", ids);
        }
        tokio::time::timeout(
            Duration::from_secs(5),
            state.docker.list_containers(Some(
                ListContainersOptionsBuilder::default()
                    .all(true)
                    .filters(&filters)
                    .build(),
            )),
        )
        .await
        .ok()
        .and_then(Result::ok)
    };

    let containers_by_id = inventory.as_ref().map(|containers| {
        containers
            .iter()
            .filter_map(|container| Some((container.id.as_deref()?, container)))
            .collect::<HashMap<_, _>>()
    });
    for item in items {
        let runtime = match (item["active_container_id"].as_str(), &containers_by_id) {
            (None | Some(""), _)
                if matches!(item["detail"].as_str(), Some("application" | "database")) =>
            {
                "not running"
            }
            (None | Some(""), _) => "not applicable",
            (_, None) => "unavailable",
            (Some(id), Some(containers)) => {
                let container = containers.get(id).filter(|container| {
                    container.labels.as_ref().is_some_and(|labels| {
                        [
                            ("io.ferrix.application", "id"),
                            ("io.ferrix.project", "project_id"),
                            ("io.ferrix.environment", "environment_id"),
                            ("io.ferrix.organization", "organization_id"),
                        ]
                        .iter()
                        .all(|(label, field)| {
                            labels.get(*label).map(String::as_str) == item[*field].as_str()
                        })
                    })
                });
                match container.and_then(|container| {
                    container
                        .state
                        .as_ref()
                        .map(|state| (state.to_string(), container.status.as_deref()))
                }) {
                    Some((state, health)) => {
                        match crate::projects::bucket(Some(&state), health, false, false) {
                            "other" if state == "running" => "starting",
                            "other" => "unknown",
                            status => status,
                        }
                    }
                    None => "missing",
                }
            }
        };
        item["runtime"] = Value::from(runtime);
    }
    inventory.is_some()
}
