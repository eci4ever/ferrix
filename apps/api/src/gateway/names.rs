use crate::AppState;

/// Load operator-owned DNS labels before allocating stable names to existing applications.
/// Reservations are retained when removed from the environment, to avoid reassigning old hosts.
pub async fn initialize_names(state: &AppState) -> Result<(), Box<dyn std::error::Error>> {
    let mut reserved: Vec<String> = std::env::var("FERRIX_RESERVED_SUBDOMAINS")
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    if let Ok(origin) = url::Url::parse(&state.auth.origin)
        && let Some(url::Host::Domain(host)) = origin.host()
    {
        // Reserve the dashboard label even while ingress is disabled or its suffix changes.
        if let Some(label) = host.split('.').next() {
            reserved.push(label.to_owned());
        }
    }
    reserve_and_allocate(&state.pool, &reserved).await?;
    Ok(())
}
async fn reserve_and_allocate(pool: &sqlx::PgPool, labels: &[String]) -> Result<(), sqlx::Error> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended(current_database() || ':' || current_schema() || ':ferrix-domain-labels',0))").execute(&mut *tx).await?;
    for label in labels {
        // Do not silently redirect or replace a stable URL if configuration now conflicts.
        sqlx::query(
            "INSERT INTO automatic_domain_reservations(label) VALUES($1) ON CONFLICT DO NOTHING",
        )
        .bind(label)
        .execute(&mut *tx)
        .await?;
        let claimed: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM applications WHERE automatic_domain_label=$1)",
        )
        .bind(label)
        .fetch_one(&mut *tx)
        .await?;
        if claimed {
            return Err(sqlx::Error::Protocol(format!(
                "Reserved subdomain {label} is already allocated to an Application. Resolve the reservation conflict before starting Ferrix."
            )));
        }
    }
    // Consistent ordering makes the first owner deterministic during an upgrade.
    let ids: Vec<uuid::Uuid> = sqlx::query_scalar("SELECT id FROM applications WHERE service_kind='application' AND automatic_domain_label IS NULL ORDER BY created_at,id FOR UPDATE")
        .fetch_all(&mut *tx).await?;
    for id in ids {
        sqlx::query("UPDATE applications SET automatic_domain_label=NULL WHERE id=$1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deployments::test_support::*;
    use futures_util::FutureExt;
    use std::panic::AssertUnwindSafe;
    use uuid::Uuid;
    async fn insert(f: &Fixture, name: &str) -> (Uuid, String) {
        let id = Uuid::new_v4();
        sqlx::query_as("INSERT INTO applications(id,environment_id,name,image,container_port) SELECT $1,environment_id,$2,'nginx:alpine',80 FROM applications WHERE id=$3 RETURNING id,automatic_domain_label")
            .bind(id).bind(name).bind(f.service).fetch_one(&f.state.pool).await.unwrap()
    }
    #[tokio::test]
    #[ignore = "requires FERRIX_TEST_DATABASE_URL"]
    async fn stable_names_preserve_legacy_routes_and_prevent_cross_application_claims() {
        let f = Fixture::new().await;
        let result = AssertUnwindSafe(async {
            let mut state = f.state.clone();
            state.gateway = crate::gateway::GatewayConfig::private_fixture().into();
            let (id, label) = insert(&f, "My Web!").await;
            assert_eq!(label, "my-web");
            let legacy = state.gateway.url(super::super::Resource::Application(id)).unwrap();
            let named = state.gateway.named_url(&label).unwrap();
            assert_eq!(named,"https://my-web.home.arpa:8443/");
            for address in [&legacy, &named] {
                let url = url::Url::parse(address).unwrap();
                assert_eq!(super::super::resolve_resource(&state,url.host_str().unwrap()).await.unwrap(),Some(super::super::Resource::Application(id)));
            }
            sqlx::query("UPDATE applications SET name='Renamed',automatic_domain_label='hijack' WHERE id=$1").bind(id).execute(&state.pool).await.unwrap();
            let stable: String = sqlx::query_scalar("SELECT automatic_domain_label FROM applications WHERE id=$1").bind(id).fetch_one(&state.pool).await.unwrap();
            assert_eq!(stable,label);
            let (_, collision) = insert(&f,"My--Web").await;
            assert!(collision.starts_with("my-web-") && collision.len()==13);
            for reserved in ["Ferrix","ssh","app-00000000000000000000000000000000"] {
                let (_, allocated) = insert(&f,reserved).await;
                assert_ne!(allocated,reserved.to_lowercase());
            }
            sqlx::query("ALTER TABLE applications DISABLE TRIGGER ferrix_application_domain_label").execute(&state.pool).await.unwrap();
            sqlx::query("UPDATE applications SET name='Existing site',automatic_domain_label=NULL WHERE id=$1").bind(f.service).execute(&state.pool).await.unwrap();
            sqlx::query("ALTER TABLE applications ENABLE TRIGGER ferrix_application_domain_label").execute(&state.pool).await.unwrap();
            reserve_and_allocate(&state.pool,&["existing-site".into()]).await.unwrap();
            let upgraded: String = sqlx::query_scalar("SELECT automatic_domain_label FROM applications WHERE id=$1").bind(f.service).fetch_one(&state.pool).await.unwrap();
            assert!(upgraded.starts_with("existing-site-"));
            reserve_and_allocate(&state.pool,&[]).await.unwrap();
            let restarted: String = sqlx::query_scalar("SELECT automatic_domain_label FROM applications WHERE id=$1").bind(f.service).fetch_one(&state.pool).await.unwrap();
            assert_eq!(upgraded,restarted);
            assert!(reserve_and_allocate(&state.pool,std::slice::from_ref(&label)).await.is_err());
            // Pending custom domains also retain their claims during allocation.
            sqlx::query("INSERT INTO application_domains(id,application_id,hostname,verification_token) VALUES($1,$2,'pending.home.arpa','proof')").bind(Uuid::new_v4()).bind(f.service).execute(&state.pool).await.unwrap();
            assert_ne!(insert(&f,"Pending").await.1,"pending");
            let router = crate::router(state.clone());
            let claim = call(&router,"POST",&format!("/api/v1/services/{}/domains",f.service),&f.cookie,serde_json::json!({"hostname":"my-web.home.arpa","route_kind":"lan"}),&[],true).await;
            assert_eq!(claim.status,axum::http::StatusCode::UNPROCESSABLE_ENTITY);
            // Distinct names normalizing to the same label are allocated safely in parallel.
            let (a,b) = tokio::join!(insert(&f,"Concurrent A!"),insert(&f,"Concurrent--A"));
            assert_ne!(a.1,b.1);
            assert!(a.1=="concurrent-a" || b.1=="concurrent-a");
            let (_, unicode) = insert(&f,"網站").await;
            assert_eq!(unicode,"application");
            let (_, long) = insert(&f,&"A".repeat(80)).await;
            assert!(long.len()<=63);
            assert!(super::super::resolve_resource(&state,"my-web.home.arpa.evil.test").await.unwrap().is_none());
        }).catch_unwind().await;
        f.finish().await;
        if let Err(error) = result {
            std::panic::resume_unwind(error)
        }
    }
}
