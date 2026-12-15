use super::*;
use crate::deployments::test_support::{Fixture, call};
use futures_util::FutureExt;
use std::{
    panic::AssertUnwindSafe,
    sync::{Arc, Mutex},
};
const KEY: &str = include_str!("fixtures/app-test-key.pem");
const PUBLIC: &str = include_str!("fixtures/app-test-public.pem");
const SECRET: &str = "disposable-app-webhook-secret";
#[test]
fn manifest_and_jwt_have_only_deployment_permissions() {
    assert!(manifest("http://localhost:5175", Uuid::new_v4()).is_err());
    let value = manifest("https://ferrix.example", Uuid::new_v4()).unwrap();
    assert_eq!(
        value["default_permissions"],
        json!({"contents":"read","metadata":"read","pull_requests":"read"})
    );
    assert_eq!(value["request_oauth_on_install"], false);
    assert_eq!(value["default_events"], json!(["push", "pull_request"]));
    assert!(value["name"].as_str().unwrap().len() < 34);
    let credential = Credentials {
        app_id: 15,
        private_key: KEY.into(),
        webhook_secret: SECRET.into(),
    };
    let encoded = jwt(&credential).unwrap();
    let decoded = jsonwebtoken::decode::<Value>(
        &encoded,
        &jsonwebtoken::DecodingKey::from_rsa_pem(PUBLIC.as_bytes()).unwrap(),
        &jsonwebtoken::Validation::new(Algorithm::RS256),
    )
    .unwrap();
    assert_eq!(decoded.claims["iss"], "15");
    assert_eq!(
        decoded.claims["exp"].as_i64().unwrap() - decoded.claims["iat"].as_i64().unwrap(),
        600
    );
    assert!(github_owner("bad/owner").is_err());
    assert!(page(0).is_err());
}
type Requests = Arc<Mutex<Vec<(String, String, Value)>>>;
async fn fake_github() -> (GithubApi, Requests, tokio::task::JoinHandle<()>) {
    use axum::{body::to_bytes, extract::Request, routing::any};
    let requests: Requests = Default::default();
    let captured = requests.clone();
    let router=Router::new().fallback(any(move |request:Request| {let requests=captured.clone();async move {
  let path=request.uri().path().to_owned();let method=request.method().to_string();
  if !path.contains("app-manifests") {
   let bearer=request.headers()["authorization"].to_str().unwrap().strip_prefix("Bearer ").unwrap();
   if bearer!="temporary-installation-token" {let jwt=jsonwebtoken::decode::<Value>(bearer,&jsonwebtoken::DecodingKey::from_rsa_pem(PUBLIC.as_bytes()).unwrap(),&jsonwebtoken::Validation::new(Algorithm::RS256)).unwrap();assert_eq!(jwt.claims["iss"],"15");}
  }
  let bytes=to_bytes(request.into_body(),2*1024*1024).await.unwrap();let body=if bytes.is_empty(){Value::Null}else{serde_json::from_slice(&bytes).unwrap()};
  requests.lock().unwrap().push((method,path.clone(),body));
  Json(match path.as_str() {
   "/app-manifests/disposable-code/conversions"=>json!({"id":15,"slug":"ferrix-fixture","pem":KEY,"webhook_secret":SECRET}),
   "/app/installations/42"=>json!({"id":42,"app_id":15,"suspended_at":null,"account":{"login":"owner"}}),
   "/app/installations/43"=>json!({"id":43,"app_id":99,"suspended_at":null,"account":{"login":"other"}}),
   "/repos/owner/repository/installation"=>json!({"id":42}),
   "/repos/other/repository/installation"=>json!({"id":43}),
   "/app/installations/42/access_tokens"=>json!({"token":"temporary-installation-token","expires_at":"2030-01-01T00:00:00Z"}),
   "/installation/repositories"=>json!({"repositories":[{"full_name":"owner/repository","default_branch":"main"}]}),
   "/repos/owner/repository/branches"=>json!([{"name":"main"},{"name":"staging"}]),
   _=>panic!("Unexpected GitHub API path {path}"),
  })
 }}));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let mut api = GithubApi::new().unwrap();
    api.base = base;
    (api, requests, task)
}
async fn identity(f: &Fixture) -> Identity {
    let mut headers = HeaderMap::new();
    headers.insert(header::COOKIE, f.cookie.parse().unwrap());
    crate::auth::sessions::resolve(&f.state, &headers)
        .await
        .unwrap()
}
#[tokio::test]
#[ignore = "requires FERRIX_TEST_DATABASE_URL"]
async fn github_app_onboarding_tokens_and_session_bound_state() {
    let f = Fixture::new().await;
    let (api, requests, task) = fake_github().await;
    let result=AssertUnwindSafe(async {
  let id=identity(&f).await;let conn=Uuid::new_v4();let start=flow(&f.state,&id,f.service,conn,"manifest").await.unwrap();
  // Missing/forged session state never causes an outbound GitHub request.
  let wrong=complete(&f.state,&id,Callback{state:"a".repeat(64),code:Some("disposable-code".into()),installation_id:None},&api).await;
  assert!(wrong.is_err());assert!(requests.lock().unwrap().is_empty());
  let _ = complete(&f.state,&id,Callback{state:start.clone(),code:Some("disposable-code".into()),installation_id:None},&api).await.unwrap();
  assert!(complete(&f.state,&id,Callback{state:start,code:Some("disposable-code".into()),installation_id:None},&api).await.is_err());
  let rows=list(State(f.state.clone()),id.clone(),Path(f.service)).await.unwrap().0;assert_eq!(rows["items"][0]["installed"],false);assert!(!rows.to_string().contains("PRIVATE KEY"));assert!(!rows.to_string().contains(SECRET));
  let cipher:Vec<u8>=sqlx::query_scalar("SELECT credentials_cipher FROM github_app_connections WHERE id=$1").bind(conn).fetch_one(&f.state.pool).await.unwrap();
  assert!(!String::from_utf8_lossy(&cipher).contains("PRIVATE KEY"));assert!(open::<Credentials>(&f.state,Uuid::new_v4(),"app-credentials",&cipher).is_err());
  let start=flow(&f.state,&id,f.service,conn,"install").await.unwrap();
  assert!(complete(&f.state,&id,Callback{state:start,code:None,installation_id:Some(43)},&api).await.is_err());
  let start=flow(&f.state,&id,f.service,conn,"install").await.unwrap();
  let _ = complete(&f.state,&id,Callback{state:start,code:None,installation_id:Some(42)},&api).await.unwrap();
  let row=connection(&f.state,conn).await.unwrap();assert_eq!(row.installation_id,Some(42));
  let edit:super::super::Edit=serde_json::from_value(json!({"mode":"github","connection_id":conn,"repository":"owner/repository","branch":"main","dockerfile":"Dockerfile","context":".","auto_deploy":true})).unwrap();
  super::super::save_with_api(State(f.state.clone()),id.clone(),Path(f.service),Json(edit),&api).await.unwrap();
  let saved=f.request("GET",&format!("/api/v1/services/{}/source",f.service),Value::Null).await.body;
  assert_eq!(saved["connection_id"],conn.to_string());assert_eq!(saved["token_saved"],false);assert_eq!(saved["webhook_configured"],true);
  assert!(!saved.to_string().contains("temporary-installation-token"));
  let source=Source{build_args:String::new(),repository:"owner/repository".into(),branch:"main".into(),context:".".into(),dockerfile:"Dockerfile".into(),token:None,connection_id:Some(conn)};
  let transient=authorize_source_with_api(&f.state,f.service,source.clone(),&api).await.unwrap();assert_eq!(transient.token.as_deref(),Some("temporary-installation-token"));assert!(source.token.is_none());
  assert!(token(&api,&f.state,&row,Some("other/repository")).await.is_err());
  let request=requests.lock().unwrap().iter().find(|(_,p,b)|p.ends_with("access_tokens") && b["repositories"].is_array()).cloned().unwrap();
  assert_eq!(request.2,json!({"permissions":{"contents":"read","metadata":"read"},"repositories":["repository"]}));
  // Foreign connections are rejected before network access.
  let foreign=Uuid::new_v4();sqlx::query("INSERT INTO auth_organizations(id,name) VALUES($1,'Foreign GitHub org')").bind(foreign).execute(&f.state.pool).await.unwrap();
  sqlx::query("UPDATE github_app_connections SET organization_id=$2 WHERE id=$1").bind(conn).bind(foreign).execute(&f.state.pool).await.unwrap();
  assert!(scoped(&f.state,&id,f.service,conn).await.is_err());assert!(authorize_source_with_api(&f.state,f.service,source,&api).await.is_err());
  sqlx::query("UPDATE github_app_connections SET organization_id=$2 WHERE id=$1").bind(conn).bind(f.org).execute(&f.state.pool).await.unwrap();
  // Expired flow and changed active session cannot complete a callback.
  let start=flow(&f.state,&id,f.service,conn,"install").await.unwrap();sqlx::query("UPDATE github_app_flows SET expires_at=now()-interval '1 second'").execute(&f.state.pool).await.unwrap();
  assert!(complete(&f.state,&id,Callback{state:start,code:None,installation_id:Some(42)},&api).await.is_err());
  let start=flow(&f.state,&id,f.service,conn,"install").await.unwrap();let mut stale=id.clone();stale.session_id=Uuid::new_v4();
  assert!(complete(&f.state,&stale,Callback{state:start,code:None,installation_id:Some(42)},&api).await.is_err());
  // An assigned developer can use its service, but cannot enumerate org App repos or initiate App setup.
  sqlx::query("INSERT INTO service_assignments(organization_id,service_id,user_id,permission) VALUES($1,$2,$3,'developer')").bind(f.org).bind(f.service).bind(f.user).execute(&f.state.pool).await.unwrap();
  sqlx::query("UPDATE auth_members SET role='member' WHERE organization_id=$1 AND user_id=$2").bind(f.org).bind(f.user).execute(&f.state.pool).await.unwrap();
  assert_eq!(f.request("GET",&format!("/api/v1/services/{}/github-apps",f.service),Value::Null).await.status,StatusCode::FORBIDDEN);
  assert_eq!(f.request("POST",&format!("/api/v1/services/{}/github-apps/connect",f.service),json!({})).await.status,StatusCode::FORBIDDEN);
  let source_read=f.request("GET",&format!("/api/v1/services/{}/source",f.service),Value::Null).await;
  assert!(!source_read.body.to_string().contains("PRIVATE KEY"));
  sqlx::query("UPDATE auth_members SET role='admin' WHERE organization_id=$1 AND user_id=$2").bind(f.org).bind(f.user).execute(&f.state.pool).await.unwrap();
  assert_eq!(f.request("GET",&format!("/api/v1/services/{}/github-apps",f.service),Value::Null).await.status,StatusCode::OK);
  disconnect(State(f.state.clone()),id,Path((f.service,conn))).await.unwrap();assert!(connection(&f.state,conn).await.is_err());
 }).catch_unwind().await;
    task.abort();
    f.finish().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}
#[tokio::test]
#[ignore = "requires FERRIX_TEST_DATABASE_URL"]
async fn github_app_webhook_signature_installation_replay_and_queue() {
    let f = Fixture::new().await;
    let result=AssertUnwindSafe(async {
  let conn=Uuid::new_v4();let credentials=Credentials{app_id:15,private_key:KEY.into(),webhook_secret:SECRET.into()};
  sqlx::query("INSERT INTO github_app_connections(id,organization_id,app_id,slug,installation_id,credentials_cipher) VALUES($1,$2,15,'ferrix-fixture',42,$3)").bind(conn).bind(f.org).bind(seal(&f.state,conn,"app-credentials",&credentials).unwrap()).execute(&f.state.pool).await.unwrap();
  let source=Source{build_args:String::new(),repository:"owner/repository".into(),branch:"main".into(),context:".".into(),dockerfile:"Dockerfile".into(),token:None,connection_id:Some(conn)};
  sqlx::query("INSERT INTO application_git_sources(application_id,repository,branch,config_cipher,revision,auto_deploy,configured_by,connection_id) VALUES($1,'owner/repository','main',$2,$3,true,$4,$5)").bind(f.service).bind(seal(&f.state,f.service,"source",&source).unwrap()).bind(Uuid::new_v4()).bind(f.user).bind(conn).execute(&f.state.pool).await.unwrap();
  let path=format!("/api/v1/webhooks/github-app/{conn}");let delivery=Uuid::new_v4();
  let mut body=json!({"installation":{"id":42},"ref":"refs/heads/main","after":"a".repeat(40),"repository":{"full_name":"owner/repository"},"sender":{"login":"fixture"}});
  async fn send(f:&Fixture,path:&str,body:&Value,delivery:Uuid,secret:&str)->crate::deployments::test_support::Reply {
   let raw=serde_json::to_string_pretty(body).unwrap();
   let mut mac=<Hmac<Sha256> as Mac>::new_from_slice(secret.as_bytes()).unwrap();mac.update(raw.as_bytes());
   call(&f.app,"POST",path,"",Value::String(raw),&[("x-github-event","push".into()),("x-github-delivery",delivery.to_string()),("x-hub-signature-256",format!("sha256={}",hex::encode(mac.finalize().into_bytes())))],false).await
  }
  assert_eq!(send(&f,&path,&body,delivery,"wrong").await.status,StatusCode::UNAUTHORIZED);
  body["installation"]["id"]=json!(43);assert_eq!(send(&f,&path,&body,delivery,SECRET).await.status,StatusCode::UNAUTHORIZED);
  body["installation"]["id"]=json!(42);body["ref"]=json!("refs/heads/other");assert_eq!(send(&f,&path,&body,delivery,SECRET).await.body["accepted"],0);
  // An earlier corrupt recipient must not suppress the healthy service. A retry
  // after removing it must not duplicate the healthy recipient's delivery.
  let broken=Uuid::nil();
  sqlx::query("INSERT INTO applications(id,environment_id,name,image,container_port) SELECT $1,environment_id,'Broken recipient','nginx:alpine',80 FROM applications WHERE id=$2").bind(broken).bind(f.service).execute(&f.state.pool).await.unwrap();
  sqlx::query("INSERT INTO application_git_sources(application_id,repository,branch,config_cipher,revision,auto_deploy,configured_by,connection_id) VALUES($1,'owner/repository','main',$2,$3,true,$4,$5)").bind(broken).bind(vec![0u8]).bind(Uuid::new_v4()).bind(f.user).bind(conn).execute(&f.state.pool).await.unwrap();
  body["ref"]=json!("refs/heads/main");
  assert!(!send(&f,&path,&body,delivery,SECRET).await.status.is_success());
  let pending:Option<Uuid>=sqlx::query_scalar("SELECT pending_delivery FROM application_git_sources WHERE application_id=$1").bind(f.service).fetch_one(&f.state.pool).await.unwrap();
  assert_eq!(pending,Some(delivery));
  sqlx::query("DELETE FROM applications WHERE id=$1").bind(broken).execute(&f.state.pool).await.unwrap();
  assert_eq!(send(&f,&path,&body,delivery,SECRET).await.body["accepted"],0);
  let delivery=Uuid::new_v4();body["after"]=json!("b".repeat(40));
  body["ref"]=json!("refs/heads/main");assert_eq!(send(&f,&path,&body,delivery,SECRET).await.body["accepted"],1);
  assert_eq!(send(&f,&path,&body,delivery,SECRET).await.body["accepted"],0);
  let old_path=format!("/api/v1/webhooks/github/{}",f.service);
  assert_eq!(send(&f,&old_path,&body,Uuid::new_v4(),SECRET).await.status,StatusCode::UNAUTHORIZED);
  let mut db=f.state.pool.acquire().await.unwrap();super::super::dispatch(&f.state,&mut db).await.unwrap();
  let cipher:Vec<u8>=sqlx::query_scalar("SELECT source_cipher FROM deployments WHERE application_id=$1").bind(f.service).fetch_one(&mut *db).await.unwrap();
  let snapshot:Source=open(&f.state,f.service,"source",&cipher).unwrap();assert_eq!(snapshot.connection_id,Some(conn));assert!(snapshot.token.is_none());
  drop(db);
  // Uninstall/suspension pauses auto-deploy; an old signed delivery cannot undo a later reinstall.
  let removed=json!({"action":"suspend","installation":{"id":42}}).to_string();let event_id=Uuid::new_v4();
  let mut mac=<Hmac<Sha256> as Mac>::new_from_slice(SECRET.as_bytes()).unwrap();mac.update(removed.as_bytes());
  let headers=[("x-github-event","installation".into()),("x-github-delivery",event_id.to_string()),("x-hub-signature-256",format!("sha256={}",hex::encode(mac.finalize().into_bytes())))];
  assert_eq!(call(&f.app,"POST",&path,"",Value::String(removed.clone()),&headers,false).await.body["status"],"disconnected");
  assert!(connection(&f.state,conn).await.unwrap().installation_id.is_none());
  assert!(!sqlx::query_scalar::<_,bool>("SELECT auto_deploy FROM application_git_sources WHERE application_id=$1").bind(f.service).fetch_one(&f.state.pool).await.unwrap());
  sqlx::query("UPDATE github_app_connections SET installation_id=42 WHERE id=$1").bind(conn).execute(&f.state.pool).await.unwrap();
  assert_eq!(call(&f.app,"POST",&path,"",Value::String(removed),&headers,false).await.body["status"],"duplicate");
  assert_eq!(connection(&f.state,conn).await.unwrap().installation_id,Some(42));
  // Browser/API list exposes only metadata, and disconnect disables queued source credentials.
  let list=f.request("GET",&format!("/api/v1/services/{}/github-apps",f.service),Value::Null).await;assert_eq!(list.status,StatusCode::OK);assert!(!list.body.to_string().contains(SECRET));
  disconnect(State(f.state.clone()),identity(&f).await,Path((f.service,conn))).await.unwrap();
  assert!(!sqlx::query_scalar::<_,bool>("SELECT enabled FROM application_git_sources WHERE application_id=$1").bind(f.service).fetch_one(&f.state.pool).await.unwrap());
  assert!(authorize_source(&f.state,f.service,snapshot).await.is_err());
 }).catch_unwind().await;
    f.finish().await;
    if let Err(e) = result {
        std::panic::resume_unwind(e)
    }
}
