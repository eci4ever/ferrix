use super::*;
#[test]
fn resolves_only_explicit_references_once_and_bounds_results() {
    let p = vec![
        "HOST=example.com".into(),
        "TOKEN=${{environment.NOPE}}".into(),
        "EMPTY=".into(),
    ];
    let e = vec!["HOST=staging.example.com".into()];
    let values = vec![
        "URL=https://${{ project.HOST }}/v1/${{environment.HOST}}".into(),
        "TOKEN=${{project.TOKEN}}".into(),
        "EMPTY=${{project.EMPTY}}".into(),
        "LITERAL=$HOME $(id)".into(),
    ];
    let (result, p_used, e_used) = resolve(&values, &p, &e).unwrap();
    assert!(p_used && e_used);
    assert_eq!(
        result,
        vec![
            "URL=https://example.com/v1/staging.example.com",
            "TOKEN=${{environment.NOPE}}",
            "EMPTY=",
            "LITERAL=$HOME $(id)"
        ]
    );
    for value in [
        "A=${{project.MISSING}}",
        "A=${{unknown.HOST}}",
        "A=${{project.HOST",
        "A=${{project.bad-key}}",
        "A=${{project.HOST.EXTRA}}",
    ] {
        assert!(resolve(&[value.into()], &p, &e).is_err(), "{value}")
    }
    assert_eq!(
        resolve(&["A=literal".into()], &p, &e).unwrap(),
        (vec!["A=literal".into()], false, false)
    );
    assert!(
        resolve(
            &["A=${{project.HUGE}}${{project.HUGE}}".into()],
            &[format!("HUGE={}", "x".repeat(9000))],
            &[]
        )
        .is_err()
    );
}
use crate::deployments::test_support::*;
#[tokio::test]
#[ignore = "requires own PostgreSQL; isolated shared variable fixtures"]
async fn shared_variables_authorization_encryption_and_deployment_snapshots() {
    let f = Fixture::new().await;
    let outcome = std::panic::AssertUnwindSafe(async {
        let (project,environment):(Uuid,Uuid)=sqlx::query_as("SELECT e.project_id,e.id FROM applications a JOIN environments e ON e.id=a.environment_id WHERE a.id=$1").bind(f.service).fetch_one(&f.state.pool).await.unwrap();
        let pp = format!("/api/v1/projects/{project}/shared-environment");
        let ep = format!("/api/v1/environments/{environment}/shared-environment");
        for (path, value) in [
            (&pp, "TOKEN=private-project\nUNUSED=never-in-container"),
            (&ep, "TOKEN=private-environment"),
        ] {
            let read = f.request("GET", path, Value::Null).await;
            assert_eq!(read.status, StatusCode::OK);
            let revision = read.body["revision"].clone();
            let save = f
                .request(
                    "PUT",
                    path,
                    json!({"revision":revision,"environment":value}),
                )
                .await;
            assert_eq!(save.status, StatusCode::OK, "{}", save.body);
            assert_eq!(
                f.request(
                    "PUT",
                    path,
                    json!({"revision":revision,"environment":"TOKEN=lost"})
                )
                .await
                .status,
                StatusCode::CONFLICT
            );
            assert_eq!(
                f.request("GET", path, Value::Null).await.body["environment"],
                value
            );
        }
        let cipher: Vec<u8> =
            sqlx::query_scalar("SELECT shared_env_cipher FROM projects WHERE id=$1")
                .bind(project)
                .fetch_one(&f.state.pool)
                .await
                .unwrap();
        assert!(!String::from_utf8_lossy(&cipher).contains("private-project"));
        assert!(open(&f.state, "project", Uuid::new_v4(), Some(&cipher)).is_err());
        assert!(open(&f.state, "environment", project, Some(&cipher)).is_err());
        let missing_env = encrypt(&f.state, f.service, &["A=${{project.MISSING}}".into()]).unwrap();
        sqlx::query("UPDATE applications SET env_cipher=$1 WHERE id=$2")
            .bind(missing_env)
            .bind(f.service)
            .execute(&f.state.pool)
            .await
            .unwrap();
        let rejected = f
            .request(
                "POST",
                &format!("/api/v1/services/{}/deploy", f.service),
                json!({}),
            )
            .await;
        assert_eq!(
            rejected.status,
            StatusCode::UNPROCESSABLE_ENTITY,
            "{}",
            rejected.body
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(
                "SELECT count(*) FROM deployments WHERE application_id=$1"
            )
            .bind(f.service)
            .fetch_one(&f.state.pool)
            .await
            .unwrap(),
            0
        );
        let values = vec![
            "A=${{project.TOKEN}}".into(),
            "B=${{environment.TOKEN}}".into(),
        ];
        sqlx::query("UPDATE applications SET env_cipher=$1 WHERE id=$2")
            .bind(encrypt(&f.state, f.service, &values).unwrap())
            .bind(f.service)
            .execute(&f.state.pool)
            .await
            .unwrap();
        let response = f
            .request(
                "POST",
                &format!("/api/v1/services/{}/deploy", f.service),
                json!({}),
            )
            .await;
        assert_eq!(response.status, StatusCode::ACCEPTED, "{}", response.body);
        let deployment: Uuid = serde_json::from_value(response.body["id"].clone()).unwrap();
        let runtime: Vec<u8> =
            sqlx::query_scalar("SELECT resolved_env_cipher FROM deployments WHERE id=$1")
                .bind(deployment)
                .fetch_one(&f.state.pool)
                .await
                .unwrap();
        assert_eq!(
            decrypt(&f.state, f.service, Some(&runtime)).unwrap(),
            vec!["A=private-project", "B=private-environment"]
        );
        assert_eq!(
            crate::deployments::ai_redact_environment(
                &f.state,
                f.service,
                Some(deployment),
                "private-project / private-environment"
            )
            .await
            .unwrap(),
            "[redacted] / [redacted]"
        );
        let read = f.request("GET", &pp, Value::Null).await;
        assert_eq!(
            f.request(
                "PUT",
                &pp,
                json!({"revision":read.body["revision"],"environment":"TOKEN=changed"})
            )
            .await
            .status,
            StatusCode::OK
        );
        sqlx::query(
            "UPDATE deployments SET status='succeeded',image_id='sha256:fixture' WHERE id=$1",
        )
        .bind(deployment)
        .execute(&f.state.pool)
        .await
        .unwrap();
        sqlx::query("UPDATE applications SET active_deployment_id=$1 WHERE id=$2")
            .bind(deployment)
            .bind(f.service)
            .execute(&f.state.pool)
            .await
            .unwrap();
        let service = f
            .request(
                "GET",
                &format!("/api/v1/services/{}", f.service),
                Value::Null,
            )
            .await;
        assert_eq!(service.status, StatusCode::OK);
        assert_eq!(service.body["pending_changes"], true);
        let response = f
            .request(
                "POST",
                &format!("/api/v1/services/{}/rollback", f.service),
                json!({"deployment_id":deployment}),
            )
            .await;
        assert_eq!(response.status, StatusCode::ACCEPTED, "{}", response.body);
        let rollback: Uuid = serde_json::from_value(response.body["id"].clone()).unwrap();
        let restored: Vec<u8> =
            sqlx::query_scalar("SELECT resolved_env_cipher FROM deployments WHERE id=$1")
                .bind(rollback)
                .fetch_one(&f.state.pool)
                .await
                .unwrap();
        assert_eq!(restored, runtime);
        assert_eq!(
            f.request(
                "GET",
                &format!("/api/v1/projects/{}/shared-environment", Uuid::new_v4()),
                Value::Null
            )
            .await
            .status,
            StatusCode::NOT_FOUND
        );
        // Even a platform admin who is only a member may not list or overwrite shared secrets.
        sqlx::query(
            "UPDATE auth_members SET role='member' WHERE user_id=$1 AND organization_id=$2",
        )
        .bind(f.user)
        .bind(f.org)
        .execute(&f.state.pool)
        .await
        .unwrap();
        for path in [&pp, &ep] {
            assert_eq!(
                f.request("GET", path, Value::Null).await.status,
                StatusCode::FORBIDDEN
            );
            assert_eq!(
                f.request(
                    "PUT",
                    path,
                    json!({"revision":Uuid::new_v4(),"environment":"LEAK=yes"})
                )
                .await
                .status,
                StatusCode::FORBIDDEN
            );
        }
    });
    use futures_util::FutureExt;
    let result = outcome.catch_unwind().await;
    f.finish().await;
    if let Err(p) = result {
        std::panic::resume_unwind(p)
    }
}
