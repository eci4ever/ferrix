use super::*;
use crate::deployments::test_support::{Fixture, ORIGIN};
use futures_util::{FutureExt, future::join_all};
use reqwest::{Client, Method};
use std::{panic::AssertUnwindSafe, time::Instant};

struct Workspace {
    org: Uuid,
    project: Uuid,
    service: Uuid,
    restricted: bool,
    sessions: Vec<(Uuid, String)>,
}

async fn seed(f: &Fixture, restricted: bool) -> Workspace {
    let org = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO auth_organizations(id,name,restrict_member_resources) VALUES($1,$2,$3)",
    )
    .bind(org)
    .bind(org.to_string())
    .bind(restricted)
    .execute(&f.state.pool)
    .await
    .unwrap();
    let service = f.seed_projects_in(org, 25).await[0];
    let project=sqlx::query_scalar("SELECT project_id FROM environments e JOIN applications a ON a.environment_id=e.id WHERE a.id=$1")
        .bind(service).fetch_one(&f.state.pool).await.unwrap();
    sqlx::query("UPDATE projects SET name=$1||name WHERE organization_id=$2")
        .bind(org.to_string())
        .bind(org)
        .execute(&f.state.pool)
        .await
        .unwrap();
    let mut sessions = Vec::new();
    for i in 0..16 {
        let role = match i {
            0 => "owner",
            1 => "admin",
            _ => "member",
        };
        let (id, cookie) = f.session_for(org, role).await;
        if restricted && i >= 2 {
            sqlx::query("INSERT INTO service_assignments(organization_id,service_id,user_id,permission) VALUES($1,$2,$3,$4)")
                .bind(org).bind(service).bind(id).bind(if i%2==0{"viewer"}else{"developer"}).execute(&f.state.pool).await.unwrap();
        }
        sessions.push((id, cookie));
    }
    Workspace {
        org,
        project,
        service,
        restricted,
        sessions,
    }
}

struct Http {
    client: Client,
    base: String,
}
impl Http {
    async fn send(
        &self,
        cookie: &str,
        method: Method,
        path: &str,
        body: Value,
        expected: StatusCode,
    ) -> Value {
        let mut req = self
            .client
            .request(method, format!("{}{path}", self.base))
            .header("cookie", cookie)
            .header("origin", ORIGIN);
        if !body.is_null() {
            req = req.json(&body);
        }
        let reply = req.send().await.unwrap();
        assert_eq!(reply.status(), expected, "{path}");
        if expected == StatusCode::NO_CONTENT {
            return Value::Null;
        }
        reply.json().await.unwrap()
    }
}

async fn verify_boundaries(http: &Http, w: &Workspace, other: &Workspace) {
    let owner = &w.sessions[0].1;
    let (user, member) = &w.sessions[2];
    http.send(
        owner,
        Method::GET,
        &format!("/services/{}", other.service),
        Value::Null,
        StatusCode::NOT_FOUND,
    )
    .await;
    http.send(
        owner,
        Method::DELETE,
        &format!("/projects/{}", other.project),
        json!({"name":"foreign"}),
        StatusCode::NOT_FOUND,
    )
    .await;
    http.send(
        member,
        Method::POST,
        "/projects",
        json!({"name":"denied"}),
        StatusCode::FORBIDDEN,
    )
    .await;
    if w.restricted {
        for permission in [Value::Null, json!("viewer")] {
            http.send(
                owner,
                Method::POST,
                &format!("/services/{}/assignments", w.service),
                json!({"user_id":user,"permission":permission}),
                StatusCode::NO_CONTENT,
            )
            .await;
            let count = usize::from(!permission.is_null());
            for path in ["/projects", "/home-summary", "/projects/service-status"] {
                let data = http
                    .send(member, Method::GET, path, Value::Null, StatusCode::OK)
                    .await;
                match path {
                    "/projects" => assert_eq!(data.as_array().unwrap().len(), count),
                    "/home-summary" => assert_eq!(data["services"], count),
                    _ => {
                        let rows = data["projects"].as_array().unwrap();
                        assert_eq!(rows.len(), count);
                        if count == 1 {
                            assert_eq!(rows[0]["id"], json!(w.project));
                            assert_eq!(rows[0]["other"], 1);
                        }
                    }
                }
            }
        }
    }
}

async fn wave(http: &Http, w: &Workspace, i: usize, round: usize) -> (bool, u128) {
    let cookie = &w.sessions[i].1;
    let start = Instant::now();
    let writing = i < 2;
    if writing {
        let name = format!("{}-{i}-{round}", w.org);
        let project = http
            .send(
                cookie,
                Method::POST,
                "/projects",
                json!({"name":name}),
                StatusCode::CREATED,
            )
            .await;
        assert_eq!(project["name"], name);
        let path = format!("/projects/{}", project["id"].as_str().unwrap());
        http.send(
            cookie,
            Method::DELETE,
            &path,
            json!({"name":name}),
            StatusCode::NO_CONTENT,
        )
        .await;
    } else {
        let prefix = w.org.to_string();
        let expected = if w.restricted { 1 } else { 500 };
        if (i + round).is_multiple_of(2) {
            let summary = http
                .send(
                    cookie,
                    Method::GET,
                    "/home-summary",
                    Value::Null,
                    StatusCode::OK,
                )
                .await;
            assert_eq!(summary["services"], expected);
            for p in summary["recent_projects"].as_array().unwrap() {
                assert!(p["name"].as_str().unwrap().starts_with(&prefix));
            }
        } else {
            let list = http
                .send(
                    cookie,
                    Method::GET,
                    "/projects",
                    Value::Null,
                    StatusCode::OK,
                )
                .await;
            let rows = list.as_array().unwrap();
            let mut services = 0;
            for p in rows {
                assert!(p["name"].as_str().unwrap().starts_with(&prefix));
                services += p["service_count"].as_u64().unwrap();
                if w.restricted {
                    assert_eq!(p["id"], json!(w.project));
                }
            }
            assert_eq!(services, expected);
        }
    }
    (writing, start.elapsed().as_micros())
}

async fn exercise(f: &Fixture, http: &Http) {
    let mut orgs = Vec::new();
    for i in 0..4 {
        orgs.push(seed(f, i % 2 == 0).await);
    }
    // Revoke and restore the viewer while other sessions read and write.
    let checks = orgs
        .iter()
        .enumerate()
        .map(|(i, w)| verify_boundaries(http, w, &orgs[(i + 1) % orgs.len()]));
    let concurrent = orgs.iter().flat_map(|w| {
        (0..16)
            .filter(|&i| i != 2)
            .map(move |i| wave(http, w, i, 0))
    });
    tokio::join!(join_all(checks), join_all(concurrent));
    let duration = std::env::var("FERRIX_MIXED_SECONDS")
        .map(|s| s.parse::<u64>().unwrap())
        .unwrap_or(0);
    let start = Instant::now();
    let mut reads = Vec::new();
    let mut writes = Vec::new();
    for round in 1.. {
        let began = Instant::now();
        let work = orgs
            .iter()
            .flat_map(|w| (0..16).map(move |i| wave(http, w, i, round)));
        for (writing, us) in join_all(work).await {
            if writing {
                writes.push(us)
            } else {
                reads.push(us)
            }
        }
        if round >= 2 && start.elapsed() >= Duration::from_secs(duration) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250).saturating_sub(began.elapsed())).await;
    }
    reads.sort_unstable();
    writes.sort_unstable();
    eprintln!(
        "ms={} reads={} read_p95_us={} write_pairs={} pair_p95_us={}",
        start.elapsed().as_millis(),
        reads.len(),
        reads[reads.len() * 95 / 100],
        writes.len(),
        writes[writes.len() * 95 / 100]
    );
    for w in orgs {
        let remaining: i64 =
            sqlx::query_scalar("SELECT count(*) FROM projects WHERE organization_id=$1")
                .bind(w.org)
                .fetch_one(&f.state.pool)
                .await
                .unwrap();
        assert_eq!(remaining, 25);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires local PostgreSQL"]
async fn mixed_organization_traffic() {
    let f = Fixture::new().await;
    let result=AssertUnwindSafe(async {
        let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http=Http{base:format!("http://{}/api/v1",listener.local_addr().unwrap()),client:Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(30)).build().unwrap()};
        tokio::select!{
            result=axum::serve(listener,f.app.clone().into_make_service_with_connect_info::<std::net::SocketAddr>())=>panic!("test server stopped: {result:?}"),
            ()=exercise(&f,&http)=>{}
        }
    }).catch_unwind().await;
    f.finish().await;
    if let Err(err) = result {
        std::panic::resume_unwind(err)
    }
}

#[tokio::test]
#[ignore = "requires local PostgreSQL"]
async fn stale_manager_cannot_create_or_delete() {
    let f = Fixture::new().await;
    let result = AssertUnwindSafe(async {
        let (user, cookie) = f.session_for(f.org, "admin").await;
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("cookie", cookie.parse().unwrap());
        let stale = crate::auth::sessions::resolve(&f.state, &headers)
            .await
            .unwrap();
        let project = Uuid::new_v4();
        sqlx::query("INSERT INTO projects(id,name,organization_id) VALUES ($1,'Keep',$2)")
            .bind(project)
            .bind(f.org)
            .execute(&f.state.pool)
            .await
            .unwrap();
        sqlx::query(
            "UPDATE auth_members SET role='member' WHERE organization_id=$1 AND user_id=$2",
        )
        .bind(f.org)
        .bind(user)
        .execute(&f.state.pool)
        .await
        .unwrap();
        let input = CreateProject {
            name: "Denied".into(),
            description: String::new(),
        };
        let created = create(State(f.state.clone()), stale.clone(), None, Json(input)).await;
        assert!(matches!(created, Err(ApiError(StatusCode::FORBIDDEN, _))));
        let removed = remove(
            State(f.state.clone()),
            stale.clone(),
            Path(project),
            None,
            Json(DeleteProject {
                name: "Keep".into(),
            }),
        )
        .await;
        assert!(matches!(removed, Err(ApiError(StatusCode::FORBIDDEN, _))));
        // Restore the role, then change only the session's active organization.
        sqlx::query("UPDATE auth_members SET role='admin' WHERE organization_id=$1 AND user_id=$2")
            .bind(f.org).bind(user).execute(&f.state.pool).await.unwrap();
        let other=Uuid::new_v4();
        sqlx::query("INSERT INTO auth_organizations(id,name) VALUES($1,'Second')")
            .bind(other).execute(&f.state.pool).await.unwrap();
        sqlx::query("INSERT INTO auth_members(organization_id,user_id,role) VALUES($1,$2,'admin')")
            .bind(other).bind(user).execute(&f.state.pool).await.unwrap();
        sqlx::query("UPDATE auth_sessions SET active_organization_id=$1 WHERE id=$2")
            .bind(other).bind(stale.session_id).execute(&f.state.pool).await.unwrap();
        let removed=remove(State(f.state.clone()),stale.clone(),Path(project),None,Json(DeleteProject{name:"Keep".into()})).await;
        assert!(matches!(removed,Err(ApiError(StatusCode::FORBIDDEN,_))));
        // A revoked credential cannot use a previously authenticated principal.
        let key=Uuid::new_v4();
        sqlx::query(
            "INSERT INTO auth_api_keys(id,user_id,organization_id,name,key_hash,prefix,scopes,expires_at,revoked_at)
             VALUES ($1,$2,$3,'revoked','unused','unused',ARRAY['read','delete'],now()+interval '1 day',now())"
        ).bind(key).bind(user).bind(f.org).execute(&f.state.pool).await.unwrap();
        let mut tx=f.state.pool.begin().await.unwrap();
        assert!(matches!(authorize_write(&mut tx,&stale,Some(key),Some(project)).await,Err(ApiError(StatusCode::FORBIDDEN,_))));
        tx.rollback().await.unwrap();
        let names: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM projects WHERE organization_id=$1 AND name IN ('Keep','Denied')",
        )
        .bind(f.org)
        .fetch_all(&f.state.pool)
        .await
        .unwrap();
        assert_eq!(names, ["Keep"]);
    })
    .catch_unwind()
    .await;
    f.finish().await;
    if let Err(err) = result {
        std::panic::resume_unwind(err)
    }
}
