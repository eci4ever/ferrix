use crate::{ApiError, AppState, auth::Identity};
use axum::{Json, Router, extract::State, routing::get};
use serde_json::{Value, json};
pub(super) fn routes() -> Router<AppState> {
    Router::new().route("/api/v1/platform/disk-alert", get(read))
}
async fn read(State(state): State<AppState>, id: Identity) -> Result<Json<Value>, ApiError> {
    id.admin()?;
    let mut alert: Value =
        sqlx::query_scalar("SELECT to_jsonb(d) FROM platform_disk_alert d WHERE singleton")
            .fetch_one(&state.pool)
            .await?;
    if alert["observed_at"]
        .as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .is_none_or(|at| chrono::Utc::now().signed_duration_since(at).num_seconds() > 60)
    {
        alert["level"] = json!("unknown");
        alert["message"] =
            json!("Disk collector is stale. Verify disk space directly before deploying.");
    }
    Ok(Json(
        json!({"alert":alert,"warning_percent":85,"critical_percent":95,"recovery_percent":80,"sustain_seconds":120}),
    ))
}
pub(super) async fn sample(state: &AppState) -> Result<(), ApiError> {
    let Some(value) = crate::monitoring::latest() else {
        return Ok(());
    };
    let fresh = value["at"]
        .as_i64()
        .is_some_and(|at| (0..30_000).contains(&(chrono::Utc::now().timestamp_millis() - at)));
    let usage = value["disk_used"]
        .as_u64()
        .zip(value["disk_total"].as_u64())
        .filter(|(_, t)| *t > 0 && fresh)
        .map(|(u, t)| 100. * u as f64 / t as f64);
    let mut tx = state.pool.begin().await?;
    let (level, since): (String, Option<chrono::DateTime<chrono::Utc>>) = sqlx::query_as(
        "SELECT level,high_since FROM platform_disk_alert WHERE singleton FOR UPDATE",
    )
    .fetch_one(&mut *tx)
    .await?;
    let now = chrono::Utc::now();
    let (next, since) = transition(&level, since, usage, now);
    let message = match next {
        "critical" => {
            "Disk usage is at least 95%. Free space before deploying or backing up. No automatic cleanup is performed."
        }
        "warning" => {
            "Disk usage is at least 85%. Review images, volumes, backups and scanner cache before removing unused data."
        }
        "unknown" => "Disk capacity is unavailable. Check the Docker host directly.",
        _ => "Disk capacity is below its warning threshold.",
    };
    sqlx::query("UPDATE platform_disk_alert SET level=$1,usage_percent=$2,observed_at=now(),high_since=$3,message=$4 WHERE singleton").bind(next).bind(usage).bind(since).bind(message).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

fn transition(
    current: &str,
    since: Option<chrono::DateTime<chrono::Utc>>,
    usage: Option<f64>,
    now: chrono::DateTime<chrono::Utc>,
) -> (&'static str, Option<chrono::DateTime<chrono::Utc>>) {
    let high = usage.is_some_and(|u| u >= 85.);
    let since = if high { since.or(Some(now)) } else { None };
    let sustained = since.is_some_and(|t| now - t >= chrono::Duration::seconds(120));
    let level = match usage {
        None => "unknown",
        Some(u) if u < 80. => "normal",
        Some(u) if u >= 95. && sustained => "critical",
        Some(u) if u >= 85. && sustained => "warning",
        _ if current == "critical" => "critical",
        _ if current == "warning" => "warning",
        _ => "normal",
    };
    (level, since)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disk_alerts_require_sustained_samples_and_recover_with_hysteresis() {
        let t = chrono::Utc::now();
        let (level, since) = transition("normal", None, Some(90.), t);
        assert_eq!(level, "normal");
        let (level, since) =
            transition(level, since, Some(90.), t + chrono::Duration::seconds(120));
        assert_eq!(level, "warning");
        assert_eq!(transition(level, since, Some(84.), t).0, "warning");
        assert_eq!(transition(level, since, Some(79.), t).0, "normal");
        assert_eq!(transition(level, since, None, t).0, "unknown");
        assert_eq!(
            transition(
                "normal",
                since,
                Some(99.),
                t + chrono::Duration::seconds(125)
            )
            .0,
            "critical"
        );
    }
}
