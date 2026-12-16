use super::*;

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Filter {
    q: String,
    page: u32,
    hours: u32,
    filter: String,
}

const VISIBLE:&str="WITH visible AS MATERIALIZED (
 SELECT a.id service_id,a.name service,e.name environment,p.name project,p.id project_id,a.active_deployment_id
 FROM projects p JOIN environments e ON e.project_id=p.id JOIN applications a ON a.environment_id=e.id
 WHERE p.organization_id=$1 AND ferrix_service_permission($2,$1,a.id) IS NOT NULL
)";
struct Report {
    rows: &'static str,
    cards: &'static str,
    order: &'static str,
    search: &'static str,
}
async fn list(
    state: AppState,
    id: Identity,
    f: Filter,
    r: Report,
) -> Result<Json<Value>, ApiError> {
    if f.q.chars().count() > 120
        || f.page > 100000
        || f.filter.len() > 32
        || !matches!(f.hours, 0 | 1 | 24 | 168)
    {
        return Err(invalid("Invalid range or search."));
    }
    let sql=format!("{VISIBLE}, entries AS ({}), matched AS MATERIALIZED (
 SELECT * FROM entries WHERE ($3='' OR strpos(lower(concat_ws(' ',project,environment,service,{})),lower($3))>0)
 AND ($4='' OR status=$4))
 SELECT jsonb_build_object('total',count(*),'summary',jsonb_build_array({}),
 'items',coalesce((SELECT jsonb_agg(item) FROM (SELECT * FROM matched ORDER BY {} LIMIT 15 OFFSET $6) item),'[]'::jsonb))
 FROM matched",r.rows,r.search,r.cards,r.order);
    Ok(Json(
        sqlx::query_scalar(&sql)
            .bind(id.organization_id)
            .bind(id.user_id)
            .bind(f.q.trim())
            .bind(f.filter)
            .bind(i32::try_from(f.hours).unwrap_or_default())
            .bind(i64::from(f.page) * 15)
            .fetch_one(&state.pool)
            .await?,
    ))
}

pub(super) async fn deployments(
    State(state): State<AppState>,
    id: Identity,
    Query(f): Query<Filter>,
) -> Result<Json<Value>, ApiError> {
    list(state,id,f,Report{
 rows:"SELECT v.*,d.id,d.status,d.created_at,d.image,d.git_commit,d.trigger_kind,d.scan_status,
 round(extract(epoch FROM (coalesce(d.finished_at,now())-d.started_at))) seconds
 FROM visible v JOIN deployments d ON d.application_id=v.service_id
 WHERE $5::int=0 OR d.created_at>=now()-$5*interval '1 hour'",
 search:"id,image,git_commit,trigger_kind,scan_status",
 cards:"count(*) FILTER(WHERE status='queued'),count(*) FILTER(WHERE status='running'),count(*) FILTER(WHERE status='succeeded'),count(*) FILTER(WHERE status='failed')",
 order:"created_at DESC,id"
 }).await
}

pub(super) async fn resources(
    State(state): State<AppState>,
    id: Identity,
    Query(mut f): Query<Filter>,
) -> Result<Json<Value>, ApiError> {
    if f.hours == 0 {
        f.hours = 24
    }
    let order = match f.filter.as_str() {
        "" | "cpu" => "cpu DESC NULLS LAST,id",
        "memory" => "memory DESC NULLS LAST,id",
        _ => return Err(invalid("Unknown ranking.")),
    };
    f.filter.clear();
    list(state,id,f,Report{
 rows:"SELECT v.*,v.service_id id,m.*,CASE WHEN cpu IS NULL AND memory IS NULL THEN 'no data' ELSE 'measured' END status
 FROM visible v CROSS JOIN LATERAL (
 SELECT round(avg(cpu) FILTER (WHERE recent) - avg(cpu) FILTER (WHERE NOT recent),3) cpu_change,
 round((avg(memory) FILTER (WHERE recent) - avg(memory) FILTER (WHERE NOT recent))/1048576,1) memory_change,
 round(avg(cpu),3) cpu,round(max(cpu),3) peak_cpu,round(avg(memory)/1048576,1) memory,
 round(max(memory)/1048576,1) peak_memory,count(*) samples,max(collected_at) latest
 FROM (SELECT collected_at>=now()-$5::int*interval '30 minutes' recent,(data->>'cpu_cores_used')::numeric cpu,(data->>'memory_used_bytes')::numeric memory,collected_at
 FROM telemetry_samples WHERE service_id=v.service_id AND NOT error AND NOT marker AND collected_at>=now()-$5::int*interval '1 hour') s
 WHERE cpu IS NOT NULL OR memory IS NOT NULL) m",
 cards:"count(*) FILTER(WHERE samples>0),sum(cpu),sum(memory),coalesce(sum(samples),0)",search:"status",order
 }).await
}

pub(super) async fn backups(
    State(state): State<AppState>,
    id: Identity,
    Query(f): Query<Filter>,
) -> Result<Json<Value>, ApiError> {
    id.manager()?;
    list(state,id,f,Report{
 rows:"SELECT v.*,j.id,j.created_at,j.engine,j.managed_database_name,j.size_bytes,
 CASE WHEN j.s3_cipher IS NULL THEN 'Local' ELSE 'S3' END storage,
 j.verification_status status,j.verification_finished_at checked
 FROM visible v JOIN database_jobs j ON j.application_id=v.service_id
 WHERE j.operation='backup' AND j.status='succeeded' AND NOT j.pruning AND j.pruned_at IS NULL
 AND j.size_bytes IS NOT NULL AND j.sha256 IS NOT NULL AND ($5::int=0 OR j.created_at>=now()-$5*interval '1 hour')",
 cards:"count(*) FILTER(WHERE status='unchecked'),count(*) FILTER(WHERE status IN ('queued','running')),count(*) FILTER(WHERE status='verified'),count(*) FILTER(WHERE status IN ('error','mismatch'))",
 search:"id,engine,managed_database_name,storage",order:"created_at DESC,id"
 }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deployments::test_support::Fixture;

    #[tokio::test]
    #[ignore = "requires FERRIX_TEST_DATABASE_URL"]
    async fn centers_scope_history_and_metrics_and_guard_verification() {
        let f = Fixture::new().await;
        let pool = &f.state.pool;
        sqlx::query(
            "INSERT INTO deployments(id,application_id,image,container_port,status,logs)
 SELECT gen_random_uuid(),$1,'demo',80,'failed','PRIVATE' FROM generate_series(1,16)",
        )
        .bind(f.service)
        .execute(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO telemetry_samples(service_id,data,collected_at,error) VALUES
 ($1,$2,now(),false),($1,$3,now(),true),($1,$3,now()-interval '2 days',false)",
        )
        .bind(f.service)
        .bind(json!({"cpu_cores_used":0.5,"memory_used_bytes":2097152}))
        .bind(json!({"cpu_cores_used":2}))
        .execute(pool)
        .await
        .unwrap();
        let history = "/api/v1/deployment-center?filter=failed&page=1&q=demo";
        let metrics = "/api/v1/resource-analytics?hours=24&filter=cpu";
        let checks = "/api/v1/backup-verification";
        let r = f.request("GET", history, Value::Null).await;
        assert_eq!(r.body["total"], 16, "{}", r.body);
        assert_eq!(r.body["items"].as_array().unwrap().len(), 1);
        assert!(!r.body.to_string().contains("PRIVATE"));
        let data = f.request("GET", metrics, Value::Null).await.body;
        assert_eq!(data["items"][0]["cpu"], 0.5, "{data}");
        assert_eq!(data["items"][0]["memory"].as_f64(), Some(2.));
        assert!(data["items"][0]["cpu_change"].is_null());
        sqlx::query("INSERT INTO telemetry_samples(service_id,data,collected_at) VALUES ($1,$2,now()-interval '18 hours')")
            .bind(f.service).bind(json!({"cpu_cores_used":0.25,"memory_used_bytes":3145728})).execute(pool).await.unwrap();
        let trend = f.request("GET", metrics, Value::Null).await.body;
        assert_eq!(trend["items"][0]["cpu_change"], 0.25);
        assert_eq!(trend["items"][0]["memory_change"].as_f64(), Some(-1.));
        assert_eq!(f.request("GET", checks, Value::Null).await.body["total"], 0);
        sqlx::query("UPDATE auth_members SET role='member' WHERE user_id=$1")
            .bind(f.user)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE auth_organizations SET restrict_member_resources=true WHERE id=$1")
            .bind(f.org)
            .execute(pool)
            .await
            .unwrap();
        for path in [metrics, history] {
            assert_eq!(f.request("GET", path, Value::Null).await.body["total"], 0);
        }
        assert_eq!(
            f.request("GET", checks, Value::Null).await.status,
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            f.request("POST", &format!("{checks}/{}", f.service), json!({}))
                .await
                .status,
            StatusCode::FORBIDDEN
        );
        sqlx::query("INSERT INTO service_assignments(organization_id,service_id,user_id,permission) VALUES($1,$2,$3,'viewer')").bind(f.org).bind(f.service).bind(f.user).execute(pool).await.unwrap();
        assert_eq!(
            f.request("GET", history, Value::Null).await.body["total"],
            16
        );
        f.finish().await;
    }
}
