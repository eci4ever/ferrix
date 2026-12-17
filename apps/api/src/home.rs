use crate::{ApiError, AppState, auth::Identity};
use axum::{Json, extract::State};
use serde_json::Value;

// One statement gives every metric the same database snapshot. No list limits
// or Docker host inventory are used to infer organization totals/runtime health.
const SUMMARY: &str = r#"
WITH actor AS MATERIALIZED (
    -- Resolve live membership once per request, including bans. A service-only
    -- grant exposes its parent project but must not expose sibling services.
    SELECT m.role IN ('owner','admin') OR NOT o.restrict_member_resources AS all_projects
    FROM auth_members m JOIN auth_organizations o ON o.id=m.organization_id
    JOIN auth_users u ON u.id=m.user_id
    WHERE m.organization_id=$1 AND m.user_id=$3
      AND NOT auth_user_banned(u.banned,u.ban_expires_at)
), granted_services AS MATERIALIZED (
    SELECT a.id, e.project_id FROM service_assignments g
    JOIN applications a ON a.id=g.service_id JOIN environments e ON e.id=a.environment_id
    WHERE g.organization_id=$1 AND g.user_id=$3
), org_projects AS MATERIALIZED (
    SELECT p.id, p.created_at, (actor.all_projects OR g.project_id IS NOT NULL) AS all_services
    FROM projects p CROSS JOIN actor
    LEFT JOIN project_assignments g ON g.project_id=p.id AND g.organization_id=$1 AND g.user_id=$3
    WHERE p.organization_id=$1 AND ($2::UUID IS NULL OR p.id=$2)
      AND (actor.all_projects OR g.project_id IS NOT NULL OR p.id IN (SELECT project_id FROM granted_services))
), org_services AS MATERIALIZED (
    SELECT a.id, a.name, a.service_kind, e.project_id
    FROM applications a JOIN environments e ON e.id = a.environment_id
    JOIN org_projects p ON p.id = e.project_id
    WHERE a.service_kind IN ('application','database')
      AND (p.all_services OR a.id IN (SELECT id FROM granted_services))
), recent_projects AS (
    SELECT id, created_at FROM org_projects ORDER BY created_at DESC, id DESC LIMIT 5
), deployment_counts AS (
    SELECT count(*) AS total,
           count(*) FILTER (WHERE d.status = 'succeeded') AS succeeded,
           count(*) FILTER (WHERE d.status = 'failed') AS failed,
           count(*) FILTER (WHERE d.status IN ('queued','running')) AS in_progress
    FROM deployments d JOIN org_services s ON s.id = d.application_id
    WHERE d.created_at >= now() - interval '24 hours'
), attention AS MATERIALIZED (
    SELECT s.id, s.name, s.project_id, d.created_at
    FROM org_services s
    JOIN LATERAL (
        SELECT status, created_at FROM deployments WHERE application_id = s.id
        ORDER BY created_at DESC, id DESC LIMIT 1
    ) d ON d.status = 'failed'
)
SELECT json_build_object(
    'projects', (SELECT count(*) FROM org_projects),
    'projects_new_7d', (SELECT count(*) FROM org_projects WHERE created_at >= now() - interval '7 days'),
    'services', (SELECT count(*) FROM org_services),
    'applications', (SELECT count(*) FROM org_services WHERE service_kind = 'application'),
    'databases', (SELECT count(*) FROM org_services WHERE service_kind = 'database'),
    'recent_projects', COALESCE((SELECT json_agg(item ORDER BY item.created_at DESC, item.id DESC) FROM (
        SELECT r.id, p.name, p.description, r.created_at, count(s.id) AS service_count
        FROM recent_projects r JOIN projects p ON p.id = r.id
        LEFT JOIN org_services s ON s.project_id = r.id
        GROUP BY r.id, r.created_at, p.id
    ) item), '[]'::json),
    'deployments_24h', deployment_counts.total,
    'succeeded_24h', deployment_counts.succeeded,
    'failed_24h', deployment_counts.failed,
    'in_progress_24h', deployment_counts.in_progress,
    'needs_attention', (SELECT count(*) FROM attention),
    'attention', COALESCE((SELECT json_agg(row_to_json(item)) FROM (
        SELECT id, name, project_id FROM attention ORDER BY created_at DESC, id DESC LIMIT 5
    ) item), '[]'::json)
) FROM deployment_counts
"#;

pub(crate) async fn get(
    State(state): State<AppState>,
    id: Identity,
    key: Option<axum::Extension<crate::auth::api_keys::KeyAccess>>,
) -> Result<Json<Value>, ApiError> {
    let summary: sqlx::types::Json<Value> = sqlx::query_scalar(SUMMARY)
        .bind(id.organization_id)
        .bind(key.and_then(|key| key.project_id))
        .bind(id.user_id)
        .fetch_one(&state.pool)
        .await?;
    Ok(Json(summary.0))
}
