use super::*;
use crate::deployments::test_support::Fixture;
use futures_util::FutureExt;
use std::{panic::AssertUnwindSafe, time::Instant};

fn volume(id: Uuid, size: i64) -> Value {
    json!({
        "Name": format!("fixture-{id}"), "Scope": "local", "Driver": "local",
        "Mountpoint": "/fixture", "Options": {},
        "Labels":{"io.ferrix.managed":"true","io.ferrix.application":id},
        "UsageData":{"Size":size,"RefCount":1}
    })
}

#[tokio::test]
#[ignore = "requires FERRIX_TEST_DATABASE_URL"]
async fn storage_and_capacity_at_scale() {
    let f = Fixture::new().await;
    let result = AssertUnwindSafe(exercise_capacity(&f)).catch_unwind().await;
    f.finish().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}

async fn exercise_capacity(f: &Fixture) {
    let pool = &f.state.pool;
    let large = std::env::var("FERRIX_LOAD_TEST").as_deref() == Ok("1");
    let (projects, rounds) = if large { (100, 5) } else { (8, 1) };
    let ids: Vec<Uuid> = sqlx::query_scalar(
            "WITH p AS (
                INSERT INTO projects(id,name,organization_id)
                SELECT gen_random_uuid(),'load-'||i,$1 FROM generate_series(1,$2::int) i RETURNING id
             ), e AS (
                INSERT INTO environments(id,name,project_id) SELECT gen_random_uuid(),'production',id FROM p RETURNING id
             )
             INSERT INTO applications(id,environment_id,name,image,container_port)
             SELECT gen_random_uuid(),e.id,'app-'||n,'demo',80 FROM e CROSS JOIN generate_series(1,20) n RETURNING id"
        ).bind(f.org).bind(projects).fetch_all(pool).await.unwrap();
    let volumes: Vec<_> = ids.iter().step_by(2).map(|id| volume(*id, 1024)).collect();
    assert_eq!(ids.len(), projects as usize * 20);
    let worker_only = large && std::env::var("FERRIX_WORKER_ONLY").as_deref() == Ok("1");
    for policy in [false, true] {
        if policy {
            sqlx::query("INSERT INTO resource_quotas(scope,scope_id,storage_bytes) VALUES ('organization',$1,1)")
                    .bind(f.org).execute(pool).await.unwrap();
        }
        for _ in 0..rounds {
            let items = volumes.clone();
            let start = Instant::now();
            reconcile(&f.state, items).await.unwrap();
            let worker = start.elapsed();
            let start = Instant::now();
            if !worker_only {
                let response = f
                    .request("GET", "/api/v1/admin/capacity", Value::Null)
                    .await;
                assert_eq!(response.status, StatusCode::OK);
                let usage = &response.body["allocated"];
                assert_eq!(usage["services"], ids.len() + 1);
                assert_eq!(usage["storage_bytes"], volumes.len() * 1024);
            }
            eprintln!(
                "policy={policy} worker_us={} capacity_us={}",
                worker.as_micros(),
                start.elapsed().as_micros()
            );
        }
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM storage_volume_usage")
            .fetch_one(pool)
            .await
            .unwrap();
        assert_eq!(count, volumes.len() as i64);
    }
    let active: bool = sqlx::query_scalar(
        "SELECT active FROM quota_storage_alerts WHERE scope='organization' AND scope_id=$1",
    )
    .bind(f.org)
    .fetch_one(pool)
    .await
    .unwrap();
    assert!(active);
    if large && !worker_only {
        let start = Instant::now();
        let reads = futures_util::future::join_all(
            (0..8).map(|_| f.request("GET", "/api/v1/admin/capacity", Value::Null)),
        );
        let (responses, write) = tokio::join!(reads, reconcile(&f.state, volumes.clone()));
        write.unwrap();
        for response in responses {
            assert_eq!(response.status, StatusCode::OK);
            assert_eq!(response.body["allocated"]["services"], ids.len() + 1);
            assert_eq!(
                response.body["allocated"]["storage_bytes"],
                volumes.len() * 1024
            );
        }
        eprintln!(
            "concurrent_reads=8 with_worker_us={}",
            start.elapsed().as_micros()
        );
    }
}

#[tokio::test]
#[ignore = "requires FERRIX_TEST_DATABASE_URL"]
async fn incomplete_inventory_and_orphaned_volumes_preserve_storage_alerts() {
    let f = Fixture::new().await;
    let result = AssertUnwindSafe(exercise_alerts(&f)).catch_unwind().await;
    f.finish().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}

async fn exercise_alerts(f: &Fixture) {
    let pool = &f.state.pool;
    let project:Uuid=sqlx::query_scalar("SELECT project_id FROM environments e JOIN applications a ON a.environment_id=e.id WHERE a.id=$1")
            .bind(f.service).fetch_one(pool).await.unwrap();
    sqlx::query(
        "INSERT INTO resource_quotas(scope,scope_id,storage_bytes) VALUES ('project',$1,10)",
    )
    .bind(project)
    .execute(pool)
    .await
    .unwrap();
    let inventory = |size| {
        let mut secondary = volume(f.service, 1);
        secondary["Name"] = json!("other");
        vec![
            volume(f.service, size),
            secondary,
            volume(Uuid::new_v4(), 999),
        ]
    };
    reconcile(&f.state, inventory(20)).await.unwrap();
    reconcile(&f.state, inventory(20)).await.unwrap();
    assert!(reconcile(&f.state, vec![json!({})]).await.is_err());
    let check = |bytes: i64, notifications: i64| async move {
        let stored: i64 =
            sqlx::query_scalar("SELECT sum(size_bytes)::bigint FROM storage_volume_usage")
                .fetch_one(pool)
                .await
                .unwrap();
        assert_eq!(stored, bytes);
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM notifications WHERE kind='storage_quota' AND project_id=$1",
        )
        .bind(project)
        .fetch_one(pool)
        .await
        .unwrap();
        assert_eq!(count, notifications);
    };
    check(21, 1).await;
    reconcile(&f.state, inventory(-1)).await.unwrap();
    check(1, 1).await;
    reconcile(&f.state, inventory(3)).await.unwrap();
    check(4, 2).await;
    sqlx::query("DELETE FROM applications WHERE id=$1")
        .bind(f.service)
        .execute(pool)
        .await
        .unwrap();
    reconcile(&f.state, inventory(18)).await.unwrap();
    check(19, 3).await;
    reconcile(&f.state, vec![]).await.unwrap();
    assert!(storage_totals(&f.state).await.unwrap().is_empty());
}
