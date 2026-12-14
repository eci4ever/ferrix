use super::*;
use crate::deployments::test_support::*;
use futures_util::FutureExt;
use std::panic::AssertUnwindSafe;
#[tokio::test]
#[ignore = "requires FERRIX_TEST_DATABASE_URL"]
async fn concurrent_reservations_and_grandfathered_capacity_are_enforced() {
    let f = Fixture::new().await;
    let result=AssertUnwindSafe(async{
  let (env,project):(Uuid,Uuid)=sqlx::query_as("SELECT a.environment_id,e.project_id FROM applications a JOIN environments e ON e.id=a.environment_id WHERE a.id=$1").bind(f.service).fetch_one(&f.state.pool).await.unwrap();
  let quota=format!("/api/v1/projects/{project}/quota");
  assert_eq!(f.request("POST",&quota,json!({"services":2,"memory_mib":1024,"cpu_centi":200,"deployments":1})).await.status,StatusCode::NO_CONTENT);
  let path=format!("/api/v1/environments/{env}/services");let a=json!({"kind":"application","name":"A","image":"nginx:alpine","container_port":80,"environment":""});let mut b=a.clone();b["name"]=json!("B");
  let (a,b)=tokio::join!(f.request("POST",&path,a),f.request("POST",&path,b));
  assert_eq!([a.status,b.status].into_iter().filter(|s|*s==StatusCode::CREATED).count(),1);assert_eq!([a.status,b.status].into_iter().filter(|s|*s==StatusCode::CONFLICT).count(),1);
  let other=if a.status==StatusCode::CREATED{a.body["id"].as_str().unwrap().to_owned()}else{b.body["id"].as_str().unwrap().to_owned()};
  let larger=json!({"name":"Git web","image":"nginx:alpine","container_port":80,"environment":"","memory_mib":768,"cpus":1});
  assert_eq!(f.request("POST",&format!("/api/v1/services/{}/configuration",f.service),larger).await.status,StatusCode::CONFLICT);
  let first_deploy=format!("/api/v1/services/{}/deploy",f.service);let other_deploy=format!("/api/v1/services/{other}/deploy");
  let (a,b)=tokio::join!(f.request("POST",&first_deploy,json!({})),f.request("POST",&other_deploy,json!({})));
  assert_eq!([a.status,b.status].into_iter().filter(|s|*s==StatusCode::ACCEPTED).count(),1);assert_eq!([a.status,b.status].into_iter().filter(|s|*s==StatusCode::CONFLICT).count(),1);
  // A new lower ceiling preserves current allocations and permits reductions.
  assert_eq!(f.request("POST",&quota,json!({"services":0,"memory_mib":256})).await.status,StatusCode::NO_CONTENT);
  let lower=json!({"name":"Git web","image":"nginx:alpine","container_port":80,"environment":"","memory_mib":256,"cpus":0.5});
  assert_eq!(f.request("POST",&format!("/api/v1/services/{}/configuration",f.service),lower).await.status,StatusCode::OK);
  sqlx::query("UPDATE auth_users SET system_role='user' WHERE id=$1").bind(f.user).execute(&f.state.pool).await.unwrap();
  assert_eq!(f.request("POST",&quota,json!({"services":100})).await.status,StatusCode::FORBIDDEN);
  assert_eq!(f.request("GET",&format!("/api/v1/projects/{}/quota",Uuid::new_v4()),Value::Null).await.status,StatusCode::NOT_FOUND);
 }).catch_unwind().await;
    f.finish().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}

#[tokio::test]
#[ignore = "requires FERRIX_TEST_DATABASE_URL"]
async fn database_limits_reserve_capacity_and_preserve_legacy_edits() {
    let f = Fixture::new().await;
    let result = AssertUnwindSafe(check_limits(&f)).catch_unwind().await;
    f.finish().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}

async fn check_limits(f: &Fixture) {
    let (env, project): (Uuid, Uuid) = sqlx::query_as(
            "SELECT a.environment_id,e.project_id FROM applications a JOIN environments e ON e.id=a.environment_id WHERE a.id=$1",
        ).bind(f.service).fetch_one(&f.state.pool).await.unwrap();
    let project_quota = format!("/api/v1/projects/{project}/quota");
    let org_quota = "/api/v1/organizations/quota";
    // The existing application reserves 512 MiB and one core.
    assert_eq!(
        f.request("POST", &project_quota, json!({"memory_mib":3584}))
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        f.request("POST", org_quota, json!({"cpu_centi":300}))
            .await
            .status,
        StatusCode::NO_CONTENT
    );
    let create = format!("/api/v1/environments/{env}/services");
    let mut input = json!({"kind":"database","name":"limits","cpus":2,"memory_mib":3072});
    for (field, bad) in [
        ("cpus", json!(0)),
        ("memory_mib", json!(5)),
        ("cpus", json!(0.011)),
        ("memory_mib", Value::Null),
        ("cpus", Value::Null),
        ("memory_mib", json!(1048577)),
    ] {
        let mut invalid = input.clone();
        invalid[field] = bad;
        assert_eq!(
            f.request("POST", &create, invalid).await.status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    let created = f.request("POST", &create, input.clone()).await;
    assert_eq!(created.status, StatusCode::CREATED);
    let service = created.body["id"].as_str().unwrap();
    let path = format!("/api/v1/services/{service}/configuration");
    let mut saved = f.request("GET", &path, Value::Null).await.body;
    assert_eq!(saved["cpus"], 2.0);
    assert_eq!(saved["memory_mib"], 3072);
    for (field, limit) in [("cpus", json!(2.01)), ("memory_mib", json!(3073))] {
        let mut edit = saved.clone();
        edit[field] = limit;
        assert_eq!(
            f.request("POST", &path, edit).await.status,
            StatusCode::CONFLICT
        );
    }
    saved.as_object_mut().unwrap().remove("cpus");
    saved.as_object_mut().unwrap().remove("memory_mib");
    assert_eq!(
        f.request("POST", &path, saved.clone()).await.status,
        StatusCode::OK
    );
    let queued = f
        .request(
            "POST",
            &format!("/api/v1/services/{service}/deploy"),
            json!({}),
        )
        .await;
    assert_eq!(queued.status, StatusCode::ACCEPTED);
    saved["cpus"] = json!(0.5);
    saved["memory_mib"] = json!(512);
    assert_eq!(f.request("POST", &path, saved).await.status, StatusCode::OK);
    for scope in [&project_quota[..], org_quota, "/api/v1/admin/capacity"] {
        let view = f.request("GET", scope, Value::Null).await;
        assert_eq!(view.body["allocated"]["cpu_centi"], 300);
        assert_eq!(view.body["allocated"]["memory_mib"], 3584);
    }
    input["name"] = json!("another");
    input["cpus"] = json!(1);
    input["memory_mib"] = json!(512);
    assert_eq!(
        f.request("POST", &create, input).await.status,
        StatusCode::CONFLICT
    );
}
