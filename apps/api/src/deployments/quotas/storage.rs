use super::*;
use std::time::Duration;
async fn collect(state: &AppState) -> Result<(), ApiError> {
    let items = crate::monitoring::volume_inventory()
        .await
        .map_err(|_| internal())?;
    reconcile(state, items).await
}

async fn reconcile(state: &AppState, items: Vec<serde_json::Value>) -> Result<(), ApiError> {
    let mut seen = Vec::with_capacity(items.len());
    let mut names = Vec::new();
    let mut apps = Vec::new();
    let mut sizes = Vec::new();
    for item in items {
        // Only retire missing entries after validating the complete inventory.
        let name = item["Name"]
            .as_str()
            .filter(|n| !n.is_empty())
            .ok_or_else(internal)?;
        seen.push(name.to_owned());
        if item["Driver"] != "local" || item["Labels"]["io.ferrix.managed"] != "true" {
            continue;
        }
        names.push(name.to_owned());
        apps.push(
            item["Labels"]["io.ferrix.application"]
                .as_str()
                .and_then(|s| Uuid::parse_str(s).ok()),
        );
        sizes.push(item["UsageData"]["Size"].as_i64().filter(|s| *s >= 0));
    }

    let mut tx = state.pool.begin().await?;
    // Resolve ownership in PostgreSQL. Unknown IDs may only refresh a retained orphan.
    sqlx::query(
        "WITH inventory AS (
            SELECT * FROM unnest($1::text[], $2::uuid[], $3::bigint[]) AS v(name,app,bytes)
         ), refreshed AS (
            UPDATE storage_volume_usage s SET size_bytes=v.bytes,checked_at=now()
            FROM inventory v WHERE s.volume_name=v.name AND s.application_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM applications WHERE id=v.app)
         )
         INSERT INTO storage_volume_usage(volume_name,application_id,project_id,organization_id,size_bytes)
         SELECT v.name,a.id,e.project_id,p.organization_id,v.bytes FROM inventory v
         JOIN applications a ON a.id=v.app JOIN environments e ON e.id=a.environment_id
         JOIN projects p ON p.id=e.project_id
         ON CONFLICT(volume_name) DO UPDATE SET application_id=EXCLUDED.application_id,
         project_id=EXCLUDED.project_id,organization_id=EXCLUDED.organization_id,
         size_bytes=EXCLUDED.size_bytes,checked_at=now()"
    ).bind(names).bind(apps).bind(sizes).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM storage_volume_usage WHERE NOT(volume_name=ANY($1))")
        .bind(seen)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let policies: Vec<(String, Uuid, i64, bool)> = sqlx::query_as(
        "SELECT q.scope,q.scope_id,q.storage_bytes,coalesce(a.active,false)
         FROM resource_quotas q LEFT JOIN quota_storage_alerts a USING (scope,scope_id)
         WHERE q.storage_bytes IS NOT NULL",
    )
    .fetch_all(&state.pool)
    .await?;
    if policies.is_empty() {
        return Ok(());
    }
    let totals = storage_totals(state).await?;
    for (scope, scope_id, limit, active) in policies {
        let key = (scope, scope_id);
        let Some(u) = totals.get(&key) else { continue };
        let high = u.storage_bytes > limit;
        if active == high {
            continue;
        }
        // Never signal recovery from an incomplete measurement. Recheck the
        // transition under the row lock below so concurrent workers notify once.
        let (scope, _) = key;
        if !high {
            let incomplete:bool=sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM storage_volume_usage
                 WHERE ($1='host' OR ($1='project' AND project_id=$2) OR ($1='organization' AND organization_id=$2))
                 AND (size_bytes IS NULL OR checked_at<=now()-interval '5 minutes'))"
            ).bind(&scope).bind(scope_id).fetch_one(&state.pool).await?;
            if incomplete {
                continue;
            }
        }
        let mut tx = state.pool.begin().await?;
        sqlx::query(
            "INSERT INTO quota_storage_alerts(scope,scope_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
        )
        .bind(&scope)
        .bind(scope_id)
        .execute(&mut *tx)
        .await?;
        let previous: bool = sqlx::query_scalar(
            "SELECT active FROM quota_storage_alerts WHERE scope=$1 AND scope_id=$2 FOR UPDATE",
        )
        .bind(&scope)
        .bind(scope_id)
        .fetch_one(&mut *tx)
        .await?;
        if previous != high {
            sqlx::query("UPDATE quota_storage_alerts SET active=$3 WHERE scope=$1 AND scope_id=$2")
                .bind(&scope)
                .bind(scope_id)
                .bind(high)
                .execute(&mut *tx)
                .await?;
            sqlx::query(
                "INSERT INTO notifications(id,organization_id,project_id,kind,title,message)
                 SELECT gen_random_uuid(),organization_id,id,'storage_quota',$3,
                 'Measured managed-volume storage crossed its advisory threshold. Review Capacity and quotas; Docker local volumes have no hard byte limit.'
                 FROM projects WHERE $1='host' OR ($1='organization' AND organization_id=$2) OR ($1='project' AND id=$2)"
            ).bind(&scope).bind(scope_id)
                .bind(if high { "Storage advisory threshold exceeded" } else { "Storage usage recovered" })
                .execute(&mut *tx).await?;
        }
        tx.commit().await?;
    }
    Ok(())
}

// Storage alerts do not need CPU limits, decrypted service configuration or deployments.
async fn storage_totals(state: &AppState) -> Result<Totals, ApiError> {
    let mut conn = state.pool.acquire().await?;
    let mut totals = Totals::new();
    let rows: Vec<(Uuid, Uuid, i64, i64)> = sqlx::query_as(
        "SELECT e.project_id,p.organization_id,sum(s.size_bytes)::bigint,count(*)
         FROM service_storage_usage s JOIN applications a ON a.id=s.application_id
         JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id
         WHERE s.checked_at>now()-interval '5 minutes' AND s.size_bytes IS NOT NULL
         GROUP BY e.project_id,p.organization_id",
    )
    .fetch_all(&mut *conn)
    .await?;
    for (project, org, storage_bytes, storage_samples) in rows {
        accumulate(
            &mut totals,
            project,
            org,
            &Usage {
                storage_bytes,
                storage_samples,
                ..Default::default()
            },
        );
    }
    add_orphans(&mut conn, &mut totals).await?;
    Ok(totals)
}

pub async fn run_worker(state: AppState, mut stop: tokio::sync::watch::Receiver<bool>) {
    let mut timer = tokio::time::interval(Duration::from_secs(120));
    timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {_=stop.changed()=>break,_=timer.tick()=>{}}
        if collect(&state).await.is_err() {
            tracing::debug!(
                "Managed volume storage measurement unavailable; previous samples will expire"
            );
        }
    }
}

#[cfg(test)]
mod tests;
