use super::*;
use crate::deployments::test_support::*;
use futures_util::FutureExt;

#[test]
fn authorities_and_image_hosts_are_canonical_and_do_not_accept_urls() {
    for (value, expected) in [
        ("https://GHCR.io/", "ghcr.io"),
        ("registry.example.com:5443", "registry.example.com:5443"),
        ("https://index.docker.io/v1/", "docker.io"),
        ("docker.io:443", "docker.io"),
    ] {
        assert_eq!(server(value).unwrap(), expected);
    }
    for value in [
        "http://registry.test",
        "https://user:token@ghcr.io",
        "ghcr.io/path",
        "ghcr.io?x=y",
        "evil.io#ghcr.io",
        "ghcr.io:invalid",
        "https://",
        "bad_host",
    ] {
        assert!(server(value).is_err(), "{value}");
    }
    for image in [
        "nginx:alpine",
        "library/nginx",
        "alice/app:v1",
        "docker.io/alice/app",
        "registry-1.docker.io/alice/app",
    ] {
        assert_eq!(image_server(image).unwrap(), "docker.io");
    }
    assert_eq!(
        image_server("ghcr.io/org/image@sha256:abc").unwrap(),
        "ghcr.io"
    );
    for host in ["ATTACKER", "LOCALHOST"] {
        let image = format!("{host}/private:tag");
        assert_eq!(image_server(&image).unwrap(), host.to_ascii_lowercase());
        assert!(matches_image("docker.io", &image).is_err());
    }
    assert!(matches_image("ghcr.io", "attacker.test/org/image").is_err());
    assert!(matches_image("ghcr.io", "ghcr.io.attacker.test/image").is_err());
}

#[tokio::test]
#[ignore = "requires own PostgreSQL; isolated private registry fixtures"]
async fn registry_permissions_encryption_rotation_binding_and_snapshots() {
    let f = Fixture::new().await;
    let outcome=std::panic::AssertUnwindSafe(async {
        let create=f.request("POST","/api/v1/registries",json!({"name":"GHCR","server":"ghcr.io","username":"pull-user","password":"registry-secret-one"})).await;
        assert_eq!(create.status,StatusCode::OK,"{}",create.body);
        let registry:Uuid=serde_json::from_value(create.body["id"].clone()).unwrap();
        let path=format!("/api/v1/registries/{registry}");
        let binding_path=format!("/api/v1/services/{}/registry",f.service);
        let foreign_org=Uuid::new_v4();let foreign_registry=Uuid::new_v4();
        sqlx::query("INSERT INTO auth_organizations(id,name) VALUES($1,'Other organization')").bind(foreign_org).execute(&f.state.pool).await.unwrap();
        sqlx::query("INSERT INTO container_registries(id,organization_id,name,server,credential_cipher,revision) VALUES($1,$2,'Foreign','ghcr.io',$3,$4)").bind(foreign_registry).bind(foreign_org).bind(vec![0_u8]).bind(Uuid::new_v4()).execute(&f.state.pool).await.unwrap();
        assert_eq!(f.request("DELETE",&format!("/api/v1/registries/{foreign_registry}"),Value::Null).await.status,StatusCode::NOT_FOUND);
        assert_eq!(f.request("PUT",&binding_path,json!({"registry_id":foreign_registry})).await.status,StatusCode::NOT_FOUND);

        let mut headers=axum::http::HeaderMap::new();headers.insert("cookie",f.cookie.parse().unwrap());
        let mut stale=crate::auth::sessions::resolve(&f.state,&headers).await.unwrap();
        stale.authenticated_at=Utc::now()-chrono::Duration::minutes(16);
        assert_eq!(remove(State(f.state.clone()),stale,Path(registry)).await.unwrap_err().0,StatusCode::UNAUTHORIZED);
        let cipher:Vec<u8>=sqlx::query_scalar("SELECT credential_cipher FROM container_registries WHERE id=$1").bind(registry).fetch_one(&f.state.pool).await.unwrap();
        assert!(!String::from_utf8_lossy(&cipher).contains("registry-secret-one"));
        assert!(crate::operations::crypt(&f.state,&purpose(Uuid::new_v4(),registry),&cipher,false).is_err());
        let list=f.request("GET","/api/v1/registries",Value::Null).await;
        assert!(!list.body.to_string().contains("registry-secret"));
        assert!(!list.body.to_string().contains("pull-user"));
        assert_eq!(f.request("PUT",&binding_path,json!({"registry_id":registry})).await.status,StatusCode::UNPROCESSABLE_ENTITY);
        sqlx::query("UPDATE applications SET image='ghcr.io/test/private:v1' WHERE id=$1").bind(f.service).execute(&f.state.pool).await.unwrap();
        assert_eq!(f.request("PUT",&binding_path,json!({"registry_id":registry})).await.status,StatusCode::NO_CONTENT);
        assert_eq!(f.request("DELETE",&path,Value::Null).await.status,StatusCode::CONFLICT);
        let queued=f.request("POST",&format!("/api/v1/applications/{}/deploy",f.service),json!({})).await;
        assert_eq!(queued.status,StatusCode::ACCEPTED,"{}",queued.body);
        let deployment:Uuid=serde_json::from_value(queued.body["id"].clone()).unwrap();
        let saved:Option<Uuid>=sqlx::query_scalar("SELECT registry_id FROM deployments WHERE id=$1").bind(deployment).fetch_one(&f.state.pool).await.unwrap();
        assert_eq!(saved,Some(registry));
        let mut tx=f.state.pool.begin().await.unwrap();
        sqlx::query("UPDATE deployments SET registry_id=NULL,source_cipher=$1 WHERE id=$2").bind(vec![0_u8]).bind(deployment).execute(&mut *tx).await.unwrap();
        snapshot(&mut tx,f.service,deployment).await.unwrap();
        let build_registry:Option<Uuid>=sqlx::query_scalar("SELECT registry_id FROM deployments WHERE id=$1").bind(deployment).fetch_one(&mut *tx).await.unwrap();
        assert_eq!(build_registry,None); // A GitHub build cannot inherit pull credentials.
        tx.rollback().await.unwrap();

        let input=json!({"name":"GHCR rotated","server":"ghcr.io","username":"","password":"registry-secret-two","revision":create.body["revision"]});
        let rotated=f.request("PUT",&path,input.clone()).await;
        assert_eq!(rotated.status,StatusCode::OK,"{}",rotated.body);
        assert_eq!(f.request("PUT",&path,input).await.status,StatusCode::CONFLICT);
        let auth=credentials(&f.state,f.org,Some(registry),"ghcr.io/test/private:v1").await.unwrap().unwrap();
        assert_eq!(auth.password.as_deref(),Some("registry-secret-two"));
        assert_eq!(auth.username.as_deref(),Some("pull-user"));
        assert!(credentials(&f.state,Uuid::new_v4(),Some(registry),"ghcr.io/test/private:v1").await.is_err());
        assert!(credentials(&f.state,f.org,Some(registry),"evil.test/private:v1").await.is_err());
        sqlx::query("UPDATE deployments SET status='failed' WHERE id=$1").bind(deployment).execute(&f.state.pool).await.unwrap();
        sqlx::query("UPDATE applications SET image='evil.test/private:v1' WHERE id=$1").bind(f.service).execute(&f.state.pool).await.unwrap();
        assert_eq!(f.request("POST",&format!("/api/v1/applications/{}/deploy",f.service),json!({})).await.status,StatusCode::UNPROCESSABLE_ENTITY);
        sqlx::query("UPDATE deployments SET status='queued' WHERE id=$1").bind(deployment).execute(&f.state.pool).await.unwrap();
        sqlx::query("INSERT INTO service_assignments(organization_id,service_id,user_id,permission) VALUES($1,$2,$3,'developer')").bind(f.org).bind(f.service).bind(f.user).execute(&f.state.pool).await.unwrap();
        sqlx::query("UPDATE auth_members SET role='member' WHERE user_id=$1 AND organization_id=$2").bind(f.user).bind(f.org).execute(&f.state.pool).await.unwrap();
        assert_eq!(f.request("GET","/api/v1/registries",Value::Null).await.status,StatusCode::FORBIDDEN);
        assert_eq!(f.request("DELETE",&path,Value::Null).await.status,StatusCode::FORBIDDEN);
        let developer=f.request("GET",&binding_path,Value::Null).await;
        assert_eq!(developer.status,StatusCode::OK);assert_eq!(developer.body["can_manage"],false);
        assert!(!developer.body.to_string().contains("registry-secret"));
        assert_eq!(f.request("PUT",&binding_path,json!({"registry_id":null})).await.status,StatusCode::FORBIDDEN);
        sqlx::query("UPDATE service_assignments SET permission='viewer' WHERE service_id=$1").bind(f.service).execute(&f.state.pool).await.unwrap();
        assert_eq!(f.request("GET",&binding_path,Value::Null).await.status,StatusCode::FORBIDDEN);
        sqlx::query("UPDATE auth_members SET role='owner' WHERE user_id=$1 AND organization_id=$2").bind(f.user).bind(f.org).execute(&f.state.pool).await.unwrap();
        assert_eq!(f.request("PUT",&binding_path,json!({"registry_id":null})).await.status,StatusCode::NO_CONTENT);
        assert_eq!(f.request("DELETE",&path,Value::Null).await.status,StatusCode::CONFLICT);
        sqlx::query("UPDATE deployments SET status='failed' WHERE id=$1").bind(deployment).execute(&f.state.pool).await.unwrap();
        assert_eq!(f.request("DELETE",&path,Value::Null).await.status,StatusCode::NO_CONTENT);
        assert!(credentials(&f.state,f.org,Some(registry),"ghcr.io/test/private:v1").await.is_err());
        let audit:String=sqlx::query_scalar("SELECT COALESCE(json_agg(t)::text,'[]') FROM auth_audit t WHERE organization_id=$1").bind(f.org).fetch_one(&f.state.pool).await.unwrap();
        assert!(audit.contains("registry.created") && audit.contains("registry.deleted"));
        assert!(!audit.contains("registry-secret"));
    }).catch_unwind().await;
    f.finish().await;
    if let Err(error) = outcome {
        std::panic::resume_unwind(error)
    }
}

#[tokio::test]
#[ignore = "requires own PostgreSQL; isolated Docker protocol fixture"]
async fn authenticated_pull_sends_only_matching_credentials_and_redacts_engine_errors() {
    use axum::{extract::OriginalUri, http::HeaderMap, routing::any};
    use base64::Engine;
    use std::sync::{Arc, Mutex};
    let f = Fixture::new().await;
    let requests = Arc::new(Mutex::new(Vec::<(String, Option<String>)>::new()));
    let captured = requests.clone();
    let router=Router::new().route("/{*path}",any(move |OriginalUri(uri):OriginalUri, headers:HeaderMap| {
        let captured=captured.clone(); async move {
            captured.lock().unwrap().push((uri.path().to_string(),headers.get("x-registry-auth").map(|v|v.to_str().unwrap().to_owned())));
            if uri.path().ends_with("/images/create") {
                if uri.query().unwrap_or_default().contains("denied") {
                    "{\"error\":\"wire-secret must never appear in a deployment error\",\"errorDetail\":{\"message\":\"wire-secret\"}}\n".to_owned()
                } else { "{\"status\":\"Downloaded\"}\n".to_owned() }
            } else { "{\"Id\":\"sha256:immutable-test-image\"}".to_owned() }
        }
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let outcome=std::panic::AssertUnwindSafe(async {
        let created=f.request("POST","/api/v1/registries",json!({"name":"Wire","server":"ghcr.io","username":"wire-user","password":"wire-secret"})).await;
        assert_eq!(created.status,StatusCode::OK,"{}",created.body);
        let registry=serde_json::from_value(created.body["id"].clone()).unwrap();
        let mut state=f.state.clone();
        state.docker=bollard::Docker::connect_with_http(&address,5,bollard::API_DEFAULT_VERSION).unwrap();
        assert_eq!(pull(&state,f.org,Some(registry),"ghcr.io/org/image:v1").await.unwrap().id.as_deref(),Some("sha256:immutable-test-image"));
        let encoded=requests.lock().unwrap()[0].1.clone().unwrap();
        let auth:Value=serde_json::from_slice(&base64::engine::general_purpose::STANDARD.decode(encoded).unwrap()).unwrap();
        assert_eq!(auth["username"],"wire-user");assert_eq!(auth["password"],"wire-secret");assert_eq!(auth["serveraddress"],"ghcr.io");
        assert!(requests.lock().unwrap()[1].1.is_none()); // No credential on image inspection.
        let count=requests.lock().unwrap().len();
        assert!(pull(&state,f.org,Some(registry),"evil.test/org/image:v1").await.is_err());
        assert_eq!(requests.lock().unwrap().len(),count); // Reject before contacting Docker.
        let hub=f.request("POST","/api/v1/registries",json!({"name":"Hub","server":"docker.io","username":"hub-user","password":"hub-secret"})).await;
        let hub=serde_json::from_value(hub.body["id"].clone()).unwrap();
        for image in ["ATTACKER/private:tag","LOCALHOST/private:tag"] {
            assert!(pull(&state,f.org,Some(hub),image).await.is_err());
            assert_eq!(requests.lock().unwrap().len(),count);
        }
        let error=pull(&state,f.org,Some(registry),"ghcr.io/org/denied:v1").await.unwrap_err();
        assert!(!error.contains("wire-secret"));
        pull(&state,f.org,None,"nginx:alpine").await.unwrap();
        let requests=requests.lock().unwrap();
        let anonymous=&requests[requests.len()-2];
        if let Some(encoded)=&anonymous.1 {
            let auth:String=String::from_utf8(base64::engine::general_purpose::STANDARD.decode(encoded).unwrap()).unwrap();
            assert!(!auth.contains("wire-secret") && !auth.contains("wire-user"));
        }
    }).catch_unwind().await;
    task.abort();
    f.finish().await;
    if let Err(error) = outcome {
        std::panic::resume_unwind(error)
    }
}

#[tokio::test]
#[ignore = "requires scripts/tests/private-registry.py disposable authenticated registry"]
async fn private_registry_real_authenticated_pull() {
    let Ok(host) = std::env::var("FERRIX_TEST_REGISTRY_HOST") else {
        return;
    };
    assert!(
        host.starts_with("localhost:"),
        "Only the disposable loopback registry is allowed"
    );
    let password = std::env::var("FERRIX_TEST_REGISTRY_PASSWORD").unwrap();
    let image = format!("{host}/ferrix-private-test:fixture");
    let f = Fixture::new().await;
    let outcome=std::panic::AssertUnwindSafe(async {
        // An image must genuinely require authentication, even when its layers are local.
        assert!(pull(&f.state,f.org,None,&image).await.is_err());
        let created=f.request("POST","/api/v1/registries",json!({"name":"Local private registry","server":host,"username":"ferrix-test","password":password})).await;
        assert_eq!(created.status,StatusCode::OK,"{}",created.body);
        let registry=serde_json::from_value(created.body["id"].clone()).unwrap();
        let pulled=pull(&f.state,f.org,Some(registry),&image).await.unwrap();
        assert!(pulled.id.as_deref().unwrap().starts_with("sha256:"));
    }).catch_unwind().await;
    f.finish().await;
    if let Err(error) = outcome {
        std::panic::resume_unwind(error)
    }
}
