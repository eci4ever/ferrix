use super::*;

pub(super) fn routes(state: AppState) -> Router<AppState> {
    Router::new()
        .route("/services/{id}/backups/summary", get(service_summary))
        .route(
            "/services/{id}/databases/{database}/backups/summary",
            get(logical_summary),
        )
        .route_layer(axum::middleware::from_fn_with_state(
            state,
            crate::auth::sessions::protect,
        ))
}

async fn service_summary(
    State(state): State<AppState>,
    identity: Identity,
    Path(service): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    identity.manager()?;
    access(&state, &identity, service).await?;
    summary(&state.pool, service, None).await
}

async fn logical_summary(
    State(state): State<AppState>,
    identity: Identity,
    Path((service, database)): Path<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    logical_policy::authorize(&state, &identity, service, database).await?;
    summary(&state.pool, service, Some(database)).await
}

async fn summary(
    pool: &sqlx::PgPool,
    service: Uuid,
    database: Option<Uuid>,
) -> Result<Json<Value>, ApiError> {
    let result: sqlx::types::Json<Value> = sqlx::query_scalar(
        r#"
        WITH policy AS (
            SELECT enabled, next_run_at, last_message FROM backup_policies
            WHERE $2::uuid IS NULL AND application_id = $1
            UNION ALL
            SELECT enabled, next_run_at, last_message FROM managed_backup_policies
            WHERE managed_database_id = $2
        )
        SELECT jsonb_build_object(
            'last_success', completed.job,
            'last_failure', failed.job,
            'schedule', (SELECT to_jsonb(policy) FROM policy)
        )
        FROM (VALUES (1)) AS anchor(id)
        LEFT JOIN LATERAL (
            SELECT jsonb_build_object('at', COALESCE(finished_at, created_at),
                                      'pruned', pruned_at IS NOT NULL) AS job
            FROM database_jobs
            WHERE application_id = $1 AND managed_database_id IS NOT DISTINCT FROM $2
                  AND operation = 'backup' AND status = 'succeeded'
            ORDER BY COALESCE(finished_at, created_at) DESC, id DESC LIMIT 1
        ) completed ON true
        LEFT JOIN LATERAL (
            SELECT jsonb_build_object('at', COALESCE(finished_at, created_at),
                                      'message', message) AS job
            FROM database_jobs
            WHERE application_id = $1 AND managed_database_id IS NOT DISTINCT FROM $2
                  AND operation = 'backup' AND status = 'failed'
            ORDER BY COALESCE(finished_at, created_at) DESC, id DESC LIMIT 1
        ) failed ON true
        "#,
    )
    .bind(service)
    .bind(database)
    .fetch_one(pool)
    .await?;
    Ok(Json(result.0))
}
