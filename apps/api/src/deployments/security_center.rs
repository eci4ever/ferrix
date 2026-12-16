//! Read stored Trivy decisions only. Active exposure and attempted deployments
//! are distinct: a blocked replacement must never change current exposure.
use super::*;

#[derive(Deserialize, Default)]
#[serde(rename_all = "snake_case")]
enum Tab {
    #[default]
    Overview,
    Vulnerabilities,
    Services,
    Exceptions,
    History,
    Policies,
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Filters {
    tab: Tab,
    q: String,
    page: u32,
    limit: u32,
}

const VISIBLE: &str = "
WITH visible AS MATERIALIZED (
 SELECT a.id service_id,a.name service,p.name project,e.name environment,a.active_deployment_id
 FROM projects p JOIN environments e ON e.project_id=p.id JOIN applications a ON a.environment_id=e.id
 WHERE p.organization_id=$1 AND ferrix_service_permission($2,$1,a.id) IS NOT NULL
), latest AS (
 SELECT v.*,coalesce(r.scan_status,d.scan_status) scan_status,coalesce(r.scan_finished_at,d.scan_finished_at) scan_finished_at,
 coalesce(r.scan_summary,d.scan_summary) scan_summary,coalesce(r.scan_report,d.scan_report) scan_report
 FROM visible v LEFT JOIN deployments d ON d.id=v.active_deployment_id AND d.application_id=v.service_id
 LEFT JOIN LATERAL (SELECT * FROM image_rescans WHERE deployment_id=d.id AND application_id=v.service_id
 AND organization_id=$1 AND image_id=d.image_id AND scan_status IN ('passed','attention')
 ORDER BY scan_finished_at DESC LIMIT 1) r ON true
), active AS (
 SELECT d.*,
   COALESCE((d.scan_summary#>>'{counts,CRITICAL}')::int,0) critical,
   COALESCE((d.scan_summary#>>'{counts,HIGH}')::int,0) high
 FROM latest d
)";

const OVERVIEW: &str = "
SELECT jsonb_build_object(
 'critical',coalesce(sum(critical),0),'high',coalesce(sum(high),0),
 'affected',count(*) FILTER (WHERE critical+high>0),
 'services',count(*),'scanned',count(scan_summary),
 'limited',count(*) FILTER (WHERE scan_summary->>'inventory_detected'='false'),
 'truncated',count(*) FILTER (WHERE (scan_summary->>'shown')::int < (scan_summary->>'total')::int),
 'exceptions',CASE WHEN $3 THEN (SELECT count(*) FROM scan_allowlist WHERE organization_id=$1 AND expires_at>now()) END,
 'last_scan',max(scan_finished_at),
 'policy',(SELECT scan_policy FROM auth_organizations WHERE id=$1)
) FROM active";

const SERVICES: &str = "
 SELECT service_id id,service_id,project,environment,service,critical,high,
   scan_status status,scan_finished_at scanned_at,scan_summary->>'image_id' image_id,
   scan_summary->'inventory_detected' inventory,scan_summary->'total' findings
 FROM active";

const FINDINGS: &str = "
 SELECT concat(a.active_deployment_id,':',f.n) id,a.service_id,a.project,a.environment,a.service,
   f.row->>'id' vulnerability,f.row->>'severity' severity,f.row->>'package' package,
   f.row->>'installed' installed,f.row->>'fixed' fixed,f.row->>'exception' exception
 FROM active a CROSS JOIN LATERAL jsonb_array_elements(a.scan_report) WITH ORDINALITY AS f(row,n)";

const HISTORY: &str = "
 SELECT d.id,v.service_id,v.project,v.environment,v.service,d.scan_status status,
   coalesce(d.scan_finished_at,d.scan_started_at,d.created_at) scanned_at,
   d.scan_summary->>'scan_policy' policy,d.scan_summary->>'image_id' image_id,
   d.scan_summary->'total' findings,d.scan_summary->'blocking_count' blocking,
   d.scan_summary#>'{counts,CRITICAL}' critical,d.scan_summary#>'{counts,HIGH}' high,
   d.scan_summary->'inventory_detected' inventory,
   d.scan_summary->'exception_count' exceptions,d.approved,d.source
 FROM visible v JOIN (
 SELECT id,application_id,scan_status,scan_finished_at,scan_started_at,created_at,scan_summary,
 scan_override_of IS NOT NULL approved,'Deployment' source FROM deployments
 WHERE scan_status IN ('running','passed','blocked','error')
 UNION ALL
 SELECT id,application_id,scan_status,scan_finished_at,scan_started_at,created_at,scan_summary,false,'Scheduled'
 FROM image_rescans WHERE organization_id=$1
 ) d ON d.application_id=v.service_id";

const EXCEPTIONS: &str = "
 SELECT id,cve,image_id,created_at,expires_at FROM scan_allowlist
 WHERE organization_id=$1 AND expires_at>now()";

pub(super) async fn read(
    State(state): State<AppState>,
    id: Identity,
    Query(filters): Query<Filters>,
) -> Result<Json<Value>, ApiError> {
    let manager = crate::auth::permissions::manager(&id);
    if filters.q.chars().count() > 120 || filters.page > 100000 || filters.limit > 100 {
        return Err(invalid(
            "Search up to 120 characters and request at most 100 rows.",
        ));
    }
    // Only fixed SQL fragments are composed. All request values are bound.
    let (rows, order, search) = match filters.tab {
        Tab::Overview => {
            return Ok(Json(
                sqlx::query_scalar(&format!("{VISIBLE} {OVERVIEW}"))
                    .bind(id.organization_id)
                    .bind(id.user_id)
                    .bind(manager)
                    .fetch_one(&state.pool)
                    .await?,
            ));
        }
        Tab::Policies => {
            return Ok(Json(sqlx::query_scalar("SELECT jsonb_build_object('policy',scan_policy,'rescan_days',rescan_days,'next_at',rescan_next_at) FROM auth_organizations WHERE id=$1")
            .bind(id.organization_id).fetch_one(&state.pool).await?));
        }
        Tab::Exceptions if !manager => {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Organization owner or admin required.",
            ));
        }
        Tab::Exceptions => (EXCEPTIONS, "expires_at,id", "cve,image_id"),
        Tab::Services => (
            SERVICES,
            "critical DESC,high DESC,service,id",
            "project,environment,service,status,image_id",
        ),
        Tab::History => (
            HISTORY,
            "scanned_at DESC,id",
            "project,environment,service,status,policy,image_id,id,source",
        ),
        Tab::Vulnerabilities => (
            FINDINGS,
            "CASE severity WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 WHEN 'LOW' THEN 4 ELSE 5 END,vulnerability,id",
            "project,environment,service,vulnerability,package,severity",
        ),
    };
    let sql=format!("{VISIBLE}, entries AS ({rows}), matched AS MATERIALIZED (
      SELECT * FROM entries WHERE $3='' OR strpos(lower(concat_ws(' ',{search})),lower($3))>0
    ) SELECT jsonb_build_object('total',(SELECT count(*) FROM matched),
      'items',coalesce((SELECT jsonb_agg(r) FROM (SELECT * FROM matched ORDER BY {order} LIMIT $4 OFFSET $5) r),'[]'::jsonb))");
    let limit = if filters.limit == 0 {
        10
    } else {
        filters.limit
    };
    Ok(Json(
        sqlx::query_scalar(&sql)
            .bind(id.organization_id)
            .bind(id.user_id)
            .bind(filters.q.trim())
            .bind(i64::from(limit))
            .bind(i64::from(filters.page) * i64::from(limit))
            .fetch_one(&state.pool)
            .await?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deployments::test_support::Fixture;

    #[tokio::test]
    #[ignore = "requires FERRIX_TEST_DATABASE_URL"]
    async fn security_center_scopes_active_scans_history_and_exceptions() {
        let f = Fixture::new().await;
        let pool = &f.state.pool;
        let image = format!("sha256:{}", "a".repeat(64));
        let active = Uuid::new_v4();
        let summary = json!({"image_id":image,"scan_policy":"strict","counts":{"CRITICAL":2,"HIGH":3},"shown":2,"total":260,"inventory_detected":true});
        let rows = json!([{"id":"CVE-2026-1234","severity":"HIGH","package":"lib","fixed":"2","installed":"1","raw":"PRIVATE"},{"id":"CVE-2026-1235","severity":"CRITICAL","package":"utils"}]);
        sqlx::query("INSERT INTO deployments(id,application_id,image,container_port,status,scan_status,scan_summary,scan_report,logs)
          VALUES($1,$2,'example',80,'succeeded','passed',$3,$4,'PRIVATE'),
          (gen_random_uuid(),$2,'other',80,'failed','blocked',$3,$4,'PRIVATE')")
          .bind(active).bind(f.service).bind(summary).bind(rows).execute(pool).await.unwrap();
        sqlx::query("UPDATE applications SET active_deployment_id=$1 WHERE id=$2")
            .bind(active)
            .bind(f.service)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO scan_allowlist(id,organization_id,image_id,cve,reason,created_at,expires_at) VALUES
          (gen_random_uuid(),$1,$2,'CVE-2026-1234','PRIVATE',now(),now()+interval '1 hour'),
          (gen_random_uuid(),$1,$2,'CVE-2026-9999','PRIVATE',now()-interval '2 hours',now()-interval '1 hour')")
          .bind(f.org).bind(image).execute(pool).await.unwrap();
        let fixture = &f;
        let read = |filter: &'static str| async move {
            let r = fixture
                .request(
                    "GET",
                    &format!("/api/v1/security-center?{filter}"),
                    Value::Null,
                )
                .await;
            assert_eq!(r.status, StatusCode::OK, "{filter} {}", r.body);
            assert!(!r.body.to_string().contains("PRIVATE"));
            r.body
        };
        let overview = read("").await;
        assert_eq!(overview["critical"], 2);
        assert_eq!(overview["high"], 3);
        assert_eq!(overview["affected"], 1);
        assert_eq!(overview["truncated"], 1);
        assert_eq!(overview["exceptions"], 1);
        assert_eq!(read("tab=history").await["total"], 2);
        assert_eq!(read("tab=history").await["items"][0]["critical"], 2);
        assert_eq!(
            f.request(
                "GET",
                "/api/v1/security-center?organization_id=other",
                Value::Null
            )
            .await
            .status,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            f.request("GET", "/api/v1/security-center?limit=101", Value::Null)
                .await
                .status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(read("tab=history&q=blocked").await["total"], 1);
        assert_eq!(read("tab=services").await["items"][0]["high"], 3);
        assert_eq!(read("tab=exceptions").await["total"], 1);
        assert_eq!(read("tab=policies").await["policy"], "recommended");
        assert_eq!(
            read("tab=vulnerabilities&limit=1&page=1").await["items"][0]["package"],
            "lib"
        );
        assert_eq!(read("tab=vulnerabilities&q=UTILS").await["total"], 1);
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
        assert_eq!(read("").await["affected"], 0);
        assert!(read("").await["exceptions"].is_null());
        assert_eq!(
            f.request("GET", "/api/v1/security-center?tab=exceptions", Value::Null)
                .await
                .status,
            StatusCode::FORBIDDEN
        );
        for tab in ["tab=services", "tab=vulnerabilities", "tab=history"] {
            assert_eq!(read(tab).await["total"], 0);
        }
        sqlx::query("INSERT INTO service_assignments(organization_id,service_id,user_id,permission) VALUES($1,$2,$3,'viewer')").bind(f.org).bind(f.service).bind(f.user).execute(pool).await.unwrap();
        assert_eq!(read("tab=history").await["total"], 2);
        assert_eq!(read("tab=history").await["items"][0]["critical"], 2);
        assert_eq!(
            f.request(
                "GET",
                "/api/v1/security-center?organization_id=other",
                Value::Null
            )
            .await
            .status,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            f.request("GET", "/api/v1/security-center?limit=101", Value::Null)
                .await
                .status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(read("").await["high"], 3);
        let org = Uuid::new_v4();
        sqlx::query("INSERT INTO auth_organizations(id,name) VALUES($1,'Other')")
            .bind(org)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO auth_members(organization_id,user_id,role) VALUES($1,$2,'owner')")
            .bind(org)
            .bind(f.user)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE auth_sessions SET active_organization_id=$1 WHERE user_id=$2")
            .bind(org)
            .bind(f.user)
            .execute(pool)
            .await
            .unwrap();
        assert_eq!(read("").await["services"], 0);
        assert_eq!(read("tab=exceptions").await["total"], 0);
        assert_eq!(read("tab=history").await["total"], 0);
        f.finish().await;
    }
}
