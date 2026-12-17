use crate::{ApiError, AppState, auth::Identity};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use bollard::query_parameters::ListContainersOptionsBuilder;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, time::Duration};
use uuid::Uuid;

const PROJECT_LIMIT: i64 = 100;

#[derive(sqlx::FromRow)]
struct RuntimeService {
    id: Option<Uuid>,
    project_id: Uuid,
    environment_id: Option<Uuid>,
    active_container_id: Option<String>,
    deployed: bool,
    last_failed: bool,
}

// A failed redeploy must not turn a still-running active container red.
pub(crate) fn bucket(
    state: Option<&str>,
    health: Option<&str>,
    deployed: bool,
    last_failed: bool,
) -> &'static str {
    match state {
        Some("dead") => "failed",
        Some("running") if health.is_some_and(|s| s.contains("(unhealthy)")) => "failed",
        Some("running") if health.is_some_and(|s| s.contains("(health: starting)")) => "other",
        Some("running") => "running",
        Some("exited" | "created" | "stopped") => "stopped",
        None if deployed || last_failed => "failed",
        _ => "other",
    }
}

pub(crate) async fn statuses(
    State(state): State<AppState>,
    id: Identity,
    key: Option<axum::Extension<crate::auth::api_keys::KeyAccess>>,
) -> Result<Json<Value>, ApiError> {
    // One snapshot for both the visible projects and their runtime metadata.
    let services = sqlx::query_as::<_, RuntimeService>(concat!(
        include_str!("projects/visible.sql"),
        "SELECT p.id AS project_id,s.id,a.environment_id,a.active_container_id,
                a.active_deployment_id IS NOT NULL AS deployed,
                COALESCE((SELECT status='failed' FROM deployments
                          WHERE application_id=s.id ORDER BY created_at DESC,id DESC LIMIT 1),false) AS last_failed
         FROM org_projects p LEFT JOIN org_services s ON s.project_id=p.id
         LEFT JOIN applications a ON a.id=s.id
         ORDER BY p.created_at DESC,p.id DESC"
    ))
    .bind(id.organization_id)
    .bind(key.and_then(|key|key.project_id))
    .bind(id.user_id)
    .bind(PROJECT_LIMIT)
    .fetch_all(&state.pool).await?;
    let mut projects: Vec<_> = services.iter().map(|row| row.project_id).collect();
    projects.dedup();
    let filters = HashMap::from([(
        "label".to_owned(),
        vec![
            "io.ferrix.managed=true".to_owned(),
            format!("io.ferrix.organization={}", id.organization_id),
        ],
    )]);
    let inventory = if services.iter().all(|s| s.id.is_none()) {
        Some(vec![])
    } else {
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
    // Index once instead of searching the Docker inventory for every service.
    let inventory = inventory.as_ref().map(|containers| {
        containers
            .iter()
            .filter_map(|container| Some((container.id.as_deref()?, container)))
            .collect::<HashMap<_, _>>()
    });
    let mut summaries: HashMap<Uuid, Value> = projects
        .iter()
        .map(|p| {
            (
                *p,
                json!({"id":p,"running":0,"stopped":0,"failed":0,"other":0,"available":true}),
            )
        })
        .collect();
    for service in services {
        let (Some(service_id), Some(environment_id)) = (service.id, service.environment_id) else {
            continue;
        };
        let summary = summaries
            .get_mut(&service.project_id)
            .expect("scoped project");
        let Some(containers) = inventory.as_ref() else {
            summary["available"] = json!(false);
            continue;
        };
        let container = service
            .active_container_id
            .as_ref()
            .and_then(|id| containers.get(id.as_str()))
            .filter(|c| {
                c.labels.as_ref().is_some_and(|l| {
                    l.get("io.ferrix.application") == Some(&service_id.to_string())
                        && l.get("io.ferrix.project") == Some(&service.project_id.to_string())
                        && l.get("io.ferrix.environment") == Some(&environment_id.to_string())
                })
            });
        let state = container
            .and_then(|c| c.state.as_ref())
            .map(ToString::to_string);
        let key = bucket(
            state.as_deref(),
            container.and_then(|c| c.status.as_deref()),
            service.deployed,
            service.last_failed,
        );
        summary[key] = json!(summary[key].as_u64().unwrap_or(0) + 1);
    }
    Ok(Json(
        json!({"checked_at":chrono::Utc::now(),"projects":projects.iter().filter_map(|p| summaries.remove(p)).collect::<Vec<_>>()}),
    ))
}

#[cfg(test)]
mod runtime_tests {
    use super::bucket;
    #[test]
    fn distinguishes_runtime_from_deployment_failures_and_unknown_states() {
        assert_eq!(bucket(Some("running"), None, true, true), "running");
        assert_eq!(
            bucket(Some("running"), Some("Up (unhealthy)"), true, false),
            "failed"
        );
        assert_eq!(
            bucket(Some("running"), Some("Up (health: starting)"), true, false),
            "other"
        );
        assert_eq!(bucket(Some("exited"), None, true, false), "stopped");
        assert_eq!(bucket(None, None, true, false), "failed");
        assert_eq!(bucket(None, None, false, true), "failed");
        assert_eq!(bucket(None, None, false, false), "other");
        assert_eq!(bucket(Some("restarting"), None, true, false), "other");
    }
}

#[derive(Serialize, sqlx::FromRow)]
pub(crate) struct Project {
    id: Uuid,
    name: String,
    description: String,
    created_at: DateTime<Utc>,
    service_count: i64,
}

#[derive(Deserialize)]
pub(crate) struct CreateProject {
    name: String,
    #[serde(default)]
    description: String,
}

impl CreateProject {
    fn validate(mut self) -> Result<Self, ApiError> {
        self.name = self.name.trim().to_owned();
        self.description = self.description.trim().to_owned();
        if self.name.is_empty() || self.name.chars().count() > 80 {
            return Err(ApiError(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Project name must contain 1–80 characters.",
            ));
        }
        if self.description.chars().count() > 500 {
            return Err(ApiError(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Description must contain at most 500 characters.",
            ));
        }
        Ok(self)
    }
}

pub(crate) async fn list(
    State(state): State<AppState>,
    id: Identity,
    key: Option<axum::Extension<crate::auth::api_keys::KeyAccess>>,
) -> Result<Json<Vec<Project>>, ApiError> {
    let projects = sqlx::query_as::<_, Project>(concat!(
        include_str!("projects/visible.sql"),
        "SELECT p.id,p.name,p.description,p.created_at,count(s.id) AS service_count
         FROM org_projects visible JOIN projects p ON p.id=visible.id
         LEFT JOIN org_services s ON s.project_id=visible.id
         GROUP BY p.id ORDER BY p.created_at DESC,p.id DESC"
    ))
    .bind(id.organization_id)
    .bind(key.and_then(|key| key.project_id))
    .bind(id.user_id)
    .bind(PROJECT_LIMIT)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(projects))
}

// Requests can wait for body extraction or a pool connection after authentication.
// Hold the live authority through commit so a demotion or session switch cannot
// leave a stale manager snapshot in charge of a project mutation.
async fn authorize_write(
    conn: &mut sqlx::PgConnection,
    id: &Identity,
    key: Option<Uuid>,
    project: Option<Uuid>,
) -> Result<(), ApiError> {
    let manager = sqlx::query(
        "SELECT 1 FROM auth_members m JOIN auth_users u ON u.id=m.user_id
         WHERE m.user_id=$1 AND m.organization_id=$2 AND m.role IN ('owner','admin')
           AND NOT auth_user_banned(u.banned,u.ban_expires_at)
         FOR SHARE OF m,u",
    )
    .bind(id.user_id)
    .bind(id.organization_id)
    .fetch_optional(&mut *conn)
    .await?;
    if manager.is_none() {
        return Err(crate::auth::forbidden());
    }
    let credential =
        if let Some(key) = key {
            sqlx::query(
                "SELECT 1 FROM auth_api_keys WHERE id=$1 AND user_id=$2 AND organization_id=$3
             AND revoked_at IS NULL AND expires_at>now() AND (project_id IS NULL OR project_id=$4)
             AND $5=ANY(scopes) FOR UPDATE",
            )
            .bind(key)
            .bind(id.user_id)
            .bind(id.organization_id)
            .bind(project)
            .bind(if project.is_some() {
                "delete"
            } else {
                "manage"
            })
            .fetch_optional(conn)
            .await?
        } else {
            sqlx::query(
            "SELECT 1 FROM auth_sessions WHERE id=$1 AND user_id=$2 AND active_organization_id=$3
             AND expires_at>now() AND absolute_expires_at>now() FOR SHARE"
        ).bind(id.session_id).bind(id.user_id).bind(id.organization_id).fetch_optional(conn).await?
        };
    credential.map(|_| ()).ok_or_else(crate::auth::forbidden)
}

pub(crate) async fn create(
    State(state): State<AppState>,
    id: Identity,
    key: Option<axum::Extension<crate::auth::api_keys::KeyAccess>>,
    Json(input): Json<CreateProject>,
) -> Result<(StatusCode, Json<Project>), ApiError> {
    id.manager()?;
    let input = input.validate()?;
    let mut tx = state.pool.begin().await?;
    authorize_write(&mut tx, &id, key.map(|k| k.id), None).await?;
    let project = sqlx::query_as::<_, Project>("INSERT INTO projects (id, name, description, organization_id) VALUES ($1, $2, $3, $4) RETURNING id, name, description, created_at, 0::bigint AS service_count")
        .bind(Uuid::new_v4()).bind(input.name).bind(input.description).bind(id.organization_id)
        .fetch_one(&mut *tx).await?;
    sqlx::query("INSERT INTO environments(id,project_id,name) VALUES($1,$2,'production')")
        .bind(Uuid::new_v4())
        .bind(project.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(project)))
}

#[derive(Deserialize)]
pub(crate) struct DeleteProject {
    name: String,
}

pub(crate) async fn remove(
    State(state): State<AppState>,
    id: Identity,
    Path(project): Path<Uuid>,
    key: Option<axum::Extension<crate::auth::api_keys::KeyAccess>>,
    Json(input): Json<DeleteProject>,
) -> Result<StatusCode, ApiError> {
    id.manager()?;
    let mut tx = state.pool.begin().await?;
    authorize_write(&mut tx, &id, key.map(|k| k.id), Some(project)).await?;
    let name: Option<String> = sqlx::query_scalar(
        "SELECT name FROM projects WHERE id=$1 AND organization_id=$2 FOR UPDATE",
    )
    .bind(project)
    .bind(id.organization_id)
    .fetch_optional(&mut *tx)
    .await?;
    let name = name.ok_or(ApiError(
        StatusCode::NOT_FOUND,
        "Project not found in this organization.",
    ))?;
    if input.name != name {
        return Err(ApiError(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Enter the project name exactly to confirm deletion.",
        ));
    }
    // Block new environments and service inserts through their foreign-key locks.
    sqlx::query("SELECT id FROM environments WHERE project_id=$1 ORDER BY id FOR UPDATE")
        .bind(project)
        .fetch_all(&mut *tx)
        .await?;
    let nonempty: bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM applications a JOIN environments e ON e.id=a.environment_id WHERE e.project_id=$1)").bind(project).fetch_one(&mut *tx).await?;
    if nonempty {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "This project still has services. Delete all services before deleting the project.",
        ));
    }
    sqlx::query("DELETE FROM projects WHERE id=$1 AND organization_id=$2")
        .bind(project)
        .bind(id.organization_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod mixed_load;
