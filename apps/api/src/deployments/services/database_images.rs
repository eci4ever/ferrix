//! New database services snapshot a registry digest; legacy snapshots remain unchanged.
use super::DatabaseEngine;

impl DatabaseEngine {
    pub(super) fn patched_image(self) -> &'static str {
        match self {
            Self::Postgres => {
                "ghcr.io/eci4ever/ferrix-database-postgres@sha256:f47d67e58092ca568e4fc8503bd315f10125c5b1934054e34c1f06481ae8ce98"
            }
            Self::Mariadb => {
                "ghcr.io/eci4ever/ferrix-database-mariadb@sha256:da5b541ed58b561e329b11a4fc731d6f9678e7635aedb41d6327e913e22a7ab0"
            }
            Self::Mongodb => {
                "ghcr.io/eci4ever/ferrix-database-mongodb@sha256:8c1f39f8d345bf30b703223e316d8db8c75ee3d18732cccdf1b88bbceeecffd4"
            }
            Self::Redis => {
                "ghcr.io/eci4ever/ferrix-database-redis@sha256:340d1fe7eb71c5e1b7eb3bb87d88cc532ac3e5c87fee9a3caaa66b1442db546f"
            }
        }
    }

    pub(super) fn valid_registry_image(self, reference: &str) -> bool {
        let engine = match self {
            Self::Postgres => "postgres",
            Self::Mariadb => "mariadb",
            Self::Mongodb => "mongodb",
            Self::Redis => "redis",
        };
        reference
            .strip_prefix(&format!(
                "ghcr.io/eci4ever/ferrix-database-{engine}@sha256:"
            ))
            .is_some_and(|digest| {
                digest.len() == 64
                    && digest
                        .bytes()
                        .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deployments::services::{DatabaseConfig, image_selection_tests::config};

    #[test]
    fn legacy_snapshots_do_not_acquire_a_new_default_on_read() {
        let legacy = config(DatabaseEngine::Postgres, None);
        let json = serde_json::to_value(&legacy).unwrap();
        assert!(json.get("registry_image").is_none());
        let decoded: DatabaseConfig = serde_json::from_value(json).unwrap();
        assert!(decoded.registry_image.is_none());
        assert!(decoded.validate().is_ok());
    }

    #[test]
    fn registry_references_are_engine_specific_immutable_and_version_independent() {
        for engine in [
            DatabaseEngine::Postgres,
            DatabaseEngine::Mariadb,
            DatabaseEngine::Mongodb,
            DatabaseEngine::Redis,
        ] {
            let reference = engine.patched_image();
            assert!(engine.valid_registry_image(reference));
            // A previously selected digest remains valid after a future default update.
            let previous = format!(
                "{}@sha256:{}",
                reference.split('@').next().unwrap(),
                "a".repeat(64)
            );
            assert!(engine.valid_registry_image(&previous));
            for invalid in [
                reference.replace("@sha256:", ":"),
                reference.replace("ghcr.io/", "attacker.test/"),
                reference.replace("sha256:", "sha256:ABC"),
                format!("{reference}/extra"),
            ] {
                assert!(!engine.valid_registry_image(&invalid));
            }
            let other = if engine == DatabaseEngine::Redis {
                DatabaseEngine::Postgres
            } else {
                DatabaseEngine::Redis
            };
            assert!(!engine.valid_registry_image(other.patched_image()));
        }
    }

    #[tokio::test]
    #[ignore = "requires own PostgreSQL; isolated schema, no database containers"]
    async fn new_databases_snapshot_defaults_and_legacy_configuration_is_preserved() {
        use crate::deployments::test_support::Fixture;
        use axum::http::StatusCode;
        use futures_util::FutureExt;
        use serde_json::{Value, json};
        use uuid::Uuid;
        let f = Fixture::new().await;
        let result = std::panic::AssertUnwindSafe(async {
            let environment: Uuid =
                sqlx::query_scalar("SELECT environment_id FROM applications WHERE id=$1")
                    .bind(f.service)
                    .fetch_one(&f.state.pool)
                    .await
                    .unwrap();
            for (name, engine) in [
                ("postgres", DatabaseEngine::Postgres),
                ("mariadb", DatabaseEngine::Mariadb),
                ("mongodb", DatabaseEngine::Mongodb),
                ("redis", DatabaseEngine::Redis),
            ] {
                let created = f
                    .request(
                        "POST",
                        &format!("/api/v1/environments/{environment}/services"),
                        json!({"kind":"database","name":name,"engine":name}),
                    )
                    .await;
                assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
                let service: Uuid = serde_json::from_value(created.body["id"].clone()).unwrap();
                let path = format!("/api/v1/services/{service}");
                let mut saved = f
                    .request("GET", &format!("{path}/configuration"), Value::Null)
                    .await
                    .body;
                assert_eq!(saved["registry_image"], engine.patched_image());
                assert_eq!(saved["image"], engine.image());
                let credentials = (saved["password"].clone(), saved["root_password"].clone());
                // An older UI submits no registry_image field. Preserve the server snapshot.
                saved.as_object_mut().unwrap().remove("registry_image");
                assert_eq!(
                    f.request("POST", &format!("{path}/configuration"), saved.clone())
                        .await
                        .status,
                    StatusCode::OK
                );
                let read = f
                    .request("GET", &format!("{path}/configuration"), Value::Null)
                    .await
                    .body;
                assert_eq!(read["registry_image"], engine.patched_image());
                assert_eq!(
                    (read["password"].clone(), read["root_password"].clone()),
                    credentials
                );
                saved["registry_image"] = json!("ghcr.io/attacker/database:latest");
                assert_eq!(
                    f.request("POST", &format!("{path}/configuration"), saved)
                        .await
                        .status,
                    StatusCode::UNPROCESSABLE_ENTITY
                );
                let queued = f
                    .request("POST", &format!("{path}/deploy"), json!({}))
                    .await;
                assert_eq!(queued.status, StatusCode::ACCEPTED, "{}", queued.body);
                let deployment: Uuid = serde_json::from_value(queued.body["id"].clone()).unwrap();
                let snapshot: Vec<u8> =
                    sqlx::query_scalar("SELECT service_cipher FROM deployments WHERE id=$1")
                        .bind(deployment)
                        .fetch_one(&f.state.pool)
                        .await
                        .unwrap();
                let snapshot: DatabaseConfig =
                    crate::deployments::services::open(&f.state, service, &snapshot).unwrap();
                assert_eq!(
                    snapshot.registry_image.as_deref(),
                    Some(engine.patched_image())
                );
                sqlx::query("UPDATE deployments SET status='failed',finished_at=now() WHERE id=$1")
                    .bind(deployment)
                    .execute(&f.state.pool)
                    .await
                    .unwrap();
                // Simulate a pre-upgrade service. Save must not adopt a registry default,
                // change passwords, or alter the already queued deployment snapshot.
                let mut legacy = snapshot.clone();
                legacy.registry_image = None;
                if engine == DatabaseEngine::Postgres {
                    legacy.image_id = Some(format!("sha256:{}", "b".repeat(64)));
                }
                let sealed =
                    crate::deployments::services::seal(&f.state, service, &legacy).unwrap();
                sqlx::query("UPDATE applications SET service_cipher=$1 WHERE id=$2")
                    .bind(sealed)
                    .bind(service)
                    .execute(&f.state.pool)
                    .await
                    .unwrap();
                let mut edit = f
                    .request("GET", &format!("{path}/configuration"), Value::Null)
                    .await
                    .body;
                edit.as_object_mut().unwrap().remove("registry_image");
                edit.as_object_mut().unwrap().remove("image_id");
                assert_eq!(
                    f.request("POST", &format!("{path}/configuration"), edit)
                        .await
                        .status,
                    StatusCode::OK
                );
                let read = f
                    .request("GET", &format!("{path}/configuration"), Value::Null)
                    .await
                    .body;
                assert!(read["registry_image"].is_null());
                assert_eq!(
                    read["image_id"],
                    serde_json::to_value(&legacy.image_id).unwrap()
                );
                assert_eq!(
                    (read["password"].clone(), read["root_password"].clone()),
                    credentials
                );
                let snapshot: Vec<u8> =
                    sqlx::query_scalar("SELECT service_cipher FROM deployments WHERE id=$1")
                        .bind(deployment)
                        .fetch_one(&f.state.pool)
                        .await
                        .unwrap();
                let snapshot: DatabaseConfig =
                    crate::deployments::services::open(&f.state, service, &snapshot).unwrap();
                assert_eq!(
                    snapshot.registry_image.as_deref(),
                    Some(engine.patched_image())
                );
                let queued = f
                    .request("POST", &format!("{path}/deploy"), json!({}))
                    .await;
                assert_eq!(queued.status, StatusCode::ACCEPTED, "{}", queued.body);
                let id: Uuid = serde_json::from_value(queued.body["id"].clone()).unwrap();
                let cipher: Vec<u8> =
                    sqlx::query_scalar("SELECT service_cipher FROM deployments WHERE id=$1")
                        .bind(id)
                        .fetch_one(&f.state.pool)
                        .await
                        .unwrap();
                let redeploy: DatabaseConfig =
                    crate::deployments::services::open(&f.state, service, &cipher).unwrap();
                assert!(redeploy.registry_image.is_none());
                assert!(redeploy == legacy);
            }
        })
        .catch_unwind()
        .await;
        f.finish().await;
        if let Err(error) = result {
            std::panic::resume_unwind(error)
        }
    }
}
