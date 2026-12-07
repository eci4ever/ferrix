//! Opt-in same-repository PR previews; production secrets, volumes and domains are not copied.
use super::*;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    enabled: bool,
}
pub(super) fn routes() -> Router<AppState> {
    Router::new().route("/services/{id}/previews", get(read).post(save))
}
async fn read(
    State(state): State<AppState>,
    id: Identity,
    Path(app): Path<Uuid>,
) -> Result<Json<Value>, ApiError> {
    access(&state, &id, app).await?;
    id.manager()?;
    let enabled:bool=sqlx::query_scalar("SELECT coalesce((SELECT enabled FROM github_preview_policies WHERE application_id=$1),false)").bind(app).fetch_one(&state.pool).await?;
    let rows:Vec<Value>=sqlx::query_scalar("SELECT to_jsonb(v) FROM github_previews v WHERE template_id=$1 ORDER BY received_at DESC LIMIT 50").bind(app).fetch_all(&state.pool).await?;
    Ok(Json(json!({"enabled":enabled,"previews":rows})))
}
async fn save(
    State(state): State<AppState>,
    id: Identity,
    Path(app): Path<Uuid>,
    Json(input): Json<Edit>,
) -> Result<StatusCode, ApiError> {
    access(&state, &id, app).await?;
    id.manager()?;
    let mut tx = state.pool.begin().await?;
    let config:Option<Vec<u8>>=sqlx::query_scalar("SELECT config_cipher FROM application_git_sources WHERE application_id=$1 AND enabled FOR UPDATE").bind(app).fetch_optional(&mut *tx).await?;
    if input.enabled && config.is_none() {
        return Err(invalid(
            "Save a GitHub source and webhook secret before enabling previews.",
        ));
    }
    if input.enabled {
        let has_secret:bool=sqlx::query_scalar("SELECT (webhook_cipher IS NOT NULL OR connection_id IS NOT NULL) FROM application_git_sources WHERE application_id=$1").bind(app).fetch_one(&mut *tx).await?;
        if !has_secret {
            return Err(invalid("Generate a GitHub webhook secret first."));
        }
    }
    sqlx::query("INSERT INTO github_preview_policies(application_id,enabled,configured_by) VALUES($1,$2,$3) ON CONFLICT(application_id) DO UPDATE SET enabled=EXCLUDED.enabled,configured_by=EXCLUDED.configured_by,updated_at=now()").bind(app).bind(input.enabled).bind(id.user_id).execute(&mut *tx).await?;
    if !input.enabled {
        sqlx::query("UPDATE github_previews SET status='closing',updated_at=now() WHERE template_id=$1 AND status<>'closed'").bind(app).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
type PrEvent = (i64, String, String, String, String);
fn payload(value: &Value, repo: &str, base: &str) -> Result<Option<PrEvent>, ApiError> {
    let number = value["number"]
        .as_i64()
        .filter(|n| *n > 0 && *n <= i32::MAX as i64)
        .ok_or_else(|| invalid("Invalid pull request number."))?;
    if value["repository"]["full_name"]
        .as_str()
        .is_none_or(|v| !v.eq_ignore_ascii_case(repo))
        || value["pull_request"]["base"]["repo"]["full_name"]
            .as_str()
            .is_none_or(|v| !v.eq_ignore_ascii_case(repo))
    {
        return Ok(None);
    }
    let action = value["action"].as_str().unwrap_or("");
    let closing = matches!(action, "closed" | "converted_to_draft")
        || (action == "edited" && value["pull_request"]["base"]["ref"] != base);
    if !closing
        && !matches!(
            action,
            "opened" | "synchronize" | "reopened" | "ready_for_review"
        )
    {
        return Ok(None);
    }
    if !closing
        && (value["pull_request"]["base"]["ref"] != base
            || value["pull_request"]["draft"] == true
            || value["pull_request"]["head"]["repo"]["full_name"]
                .as_str()
                .is_none_or(|v| !v.eq_ignore_ascii_case(repo)))
    {
        return Ok(None);
    }
    // A closed/deleted head may no longer have a repository. Only an existing tracked PR can be closed.
    let sha = if closing {
        value["pull_request"]["head"]["sha"]
            .as_str()
            .filter(|v| commit(v))
            .unwrap_or("0000000000000000000000000000000000000000")
            .to_owned()
    } else {
        value["pull_request"]["head"]["sha"]
            .as_str()
            .filter(|v| commit(v))
            .ok_or_else(|| invalid("Invalid PR head SHA."))?
            .to_owned()
    };
    let clean = |v: &Value, max: usize| {
        v.as_str()
            .unwrap_or("")
            .chars()
            .filter(|c| !c.is_control())
            .take(max)
            .collect::<String>()
    };
    Ok(Some((
        number,
        sha,
        clean(&value["pull_request"]["title"], 160),
        clean(&value["sender"]["login"], 80),
        if closing {
            "closed".into()
        } else {
            action.into()
        },
    )))
}
pub(super) async fn receive(
    state: &AppState,
    app: Uuid,
    row: &Saved,
    delivery: Uuid,
    bytes: &[u8],
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| invalid("Invalid pull request payload."))?;
    let Some((number, sha, title, sender, action)) = payload(&value, &row.repository, &row.branch)?
    else {
        return Ok((StatusCode::OK, Json(json!({"status":"ignored"}))));
    };
    let mut tx = state.pool.begin().await?;
    let enabled:Option<bool>=sqlx::query_scalar("SELECT p.enabled FROM github_preview_policies p JOIN application_git_sources s ON s.application_id=p.application_id WHERE p.application_id=$1 AND s.enabled AND s.revision=$2 FOR UPDATE OF p,s").bind(app).bind(row.revision).fetch_optional(&mut *tx).await?;
    if enabled != Some(true) {
        return Ok((StatusCode::OK, Json(json!({"status":"ignored"}))));
    }
    let inserted=sqlx::query("INSERT INTO github_webhook_deliveries(application_id,delivery_id,payload_hash) VALUES($1,$2,$3) ON CONFLICT DO NOTHING").bind(app).bind(delivery).bind(hex::encode(Sha256::digest(bytes))).execute(&mut *tx).await?.rows_affected();
    if inserted == 0 {
        return Ok((StatusCode::OK, Json(json!({"status":"duplicate"}))));
    }
    if action == "closed" {
        sqlx::query("UPDATE github_previews SET status='closing',received_at=now(),updated_at=now() WHERE template_id=$1 AND pull_request=$2").bind(app).bind(number).execute(&mut *tx).await?;
    } else {
        let count:i64=sqlx::query_scalar("SELECT count(*) FROM github_previews WHERE template_id=$1 AND status<>'closed' AND pull_request<>$2").bind(app).bind(number).fetch_one(&mut *tx).await?;
        if count >= 5 {
            return Err(invalid(
                "At most five active PR previews are allowed per application.",
            ));
        }
        sqlx::query("INSERT INTO github_previews(id,template_id,pull_request,head_sha,title,sender) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(template_id,pull_request) DO UPDATE SET head_sha=EXCLUDED.head_sha,title=EXCLUDED.title,sender=EXCLUDED.sender,status='pending',received_at=now(),updated_at=now()").bind(Uuid::new_v4()).bind(app).bind(number).bind(sha).bind(title).bind(sender).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, Json(json!({"status":"accepted"}))))
}
async fn actor(state: &AppState, template: Uuid) -> Result<Option<Identity>, sqlx::Error> {
    sqlx::query_as("SELECT '00000000-0000-0000-0000-000000000000'::uuid AS session_id,u.id AS user_id,u.name,u.email,u.system_role,o.id AS organization_id,o.name AS organization_name,m.role,now() AS authenticated_at,now()+interval '1 hour' AS expires_at FROM github_preview_policies s JOIN applications a ON a.id=s.application_id JOIN environments e ON e.id=a.environment_id JOIN projects p ON p.id=e.project_id JOIN auth_organizations o ON o.id=p.organization_id JOIN auth_users u ON u.id=s.configured_by JOIN auth_members m ON m.user_id=u.id AND m.organization_id=o.id WHERE a.id=$1 AND m.role IN ('owner','admin') AND NOT auth_user_banned(u.banned,u.ban_expires_at)").bind(template).fetch_optional(&state.pool).await
}
pub(in crate::deployments) async fn cycle(
    state: &AppState,
    conn: &mut sqlx::PgConnection,
) -> Result<(), String> {
    let rows:Vec<(Uuid,Uuid,String,Option<Uuid>,String)>=sqlx::query_as("SELECT id,template_id,head_sha,service_id,status FROM github_previews WHERE status IN ('pending','closing') ORDER BY updated_at LIMIT 5").fetch_all(&mut *conn).await.map_err(|_|"Could not read preview jobs.")?;
    for (preview, template, sha, service, status) in rows {
        let result = process(state, preview, template, &sha, service, &status).await;
        if let Err(error) = result {
            if error.0 == StatusCode::CONFLICT {
                continue;
            }
            sqlx::query("UPDATE github_previews SET status='error',message=$2,updated_at=now() WHERE id=$1 AND head_sha=$3 AND status=$4").bind(preview).bind(error.1).bind(&sha).bind(&status).execute(&mut *conn).await.map_err(|_|"Could not record preview failure.")?;
        }
    }
    Ok(())
}
async fn process(
    state: &AppState,
    preview: Uuid,
    template: Uuid,
    sha: &str,
    service: Option<Uuid>,
    status: &str,
) -> Result<(), ApiError> {
    let id = actor(state, template).await?.ok_or(ApiError(
        StatusCode::FORBIDDEN,
        "Preview owner no longer has organization manager permission.",
    ))?;
    if status == "closing" {
        if let Some(app) = service
            && let Ok(current) = app_access(state, &id, app).await
        {
            services::removal::remove(
                State(state.clone()),
                id.clone(),
                Path(app),
                Json(services::removal::Confirmation {
                    name: current.name,
                    remove_data: false,
                }),
            )
            .await?;
        }
        let environment: Option<Uuid> =
            sqlx::query_scalar("SELECT environment_id FROM github_previews WHERE id=$1")
                .bind(preview)
                .fetch_one(&state.pool)
                .await?;
        if let Some(env) = environment {
            sqlx::query("DELETE FROM environments WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM applications WHERE environment_id=$1)").bind(env).execute(&state.pool).await?;
        }
        sqlx::query("UPDATE github_previews SET status='closed',message='Preview closed. Any user-added volume was retained.',updated_at=now() WHERE id=$1 AND status='closing'").bind(preview).execute(&state.pool).await?;
        return Ok(());
    }
    let mut tx = state.pool.begin().await?;
    let reserved = quotas::reserve(state, &mut tx).await?;
    let enabled: bool = sqlx::query_scalar(
        "SELECT enabled FROM github_preview_policies WHERE application_id=$1 FOR UPDATE",
    )
    .bind(template)
    .fetch_one(&mut *tx)
    .await?;
    if !enabled {
        return Ok(());
    }
    let current: Option<String> = sqlx::query_scalar(
        "SELECT head_sha FROM github_previews WHERE id=$1 AND status='pending' FOR UPDATE",
    )
    .bind(preview)
    .fetch_optional(&mut *tx)
    .await?;
    if current.as_deref() != Some(sha) {
        return Ok(());
    }
    let source: Option<Vec<u8>> = sqlx::query_scalar(
        "SELECT config_cipher FROM application_git_sources WHERE application_id=$1 AND enabled",
    )
    .bind(template)
    .fetch_optional(&mut *tx)
    .await?;
    let mut source: Source = open(
        state,
        template,
        "source",
        &source.ok_or_else(|| invalid("GitHub source is no longer enabled."))?,
    )?;
    source.branch = sha.into();
    let app = if let Some(app) = service {
        app_access(state, &id, app).await?;
        sqlx::query("SELECT id FROM applications WHERE id=$1 FOR UPDATE")
            .bind(app)
            .execute(&mut *tx)
            .await?;
        app
    } else {
        let original = app_access(state, &id, template).await?;
        project_bundles::lock_app(&mut tx, template, id.organization_id).await?;
        let mut runtime = application_runtime::load(state, template).await?;
        if runtime.worker_mode {
            return Err(invalid(
                "PR previews require a web application, not a background worker.",
            ));
        }
        runtime.storage = None;
        // Commands can contain credentials too. Start previews from the image CMD and a non-secret TCP probe.
        runtime.command.clear();
        runtime.readiness = crate::deployments::readiness::Readiness {
            mode: "tcp".into(),
            ..Default::default()
        };
        let environment = Uuid::new_v4();
        let app = Uuid::new_v4();
        let number: i64 =
            sqlx::query_scalar("SELECT pull_request FROM github_previews WHERE id=$1")
                .bind(preview)
                .fetch_one(&mut *tx)
                .await?;
        sqlx::query("INSERT INTO environments(id,project_id,name) VALUES($1,$2,$3)")
            .bind(environment)
            .bind(original.project_id)
            .bind(format!(
                "preview-pr-{number}-{}",
                &preview.simple().to_string()[..8]
            ))
            .execute(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO applications(id,environment_id,name,image,container_port,service_cipher) VALUES($1,$2,$3,$4,$5,$6)").bind(app).bind(environment).bind(format!("PR #{number}")).bind(original.image).bind(original.container_port).bind(services::seal(state,app,&runtime)?).execute(&mut *tx).await?;
        sqlx::query("UPDATE github_previews SET service_id=$2,environment_id=$3 WHERE id=$1")
            .bind(preview)
            .bind(app)
            .bind(environment)
            .execute(&mut *tx)
            .await?;
        app
    };
    let busy:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM deployments WHERE application_id=$1 AND (status IN ('queued','running') OR restore_container_id IS NOT NULL))").bind(app).fetch_one(&mut *tx).await?;
    if busy {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Preview deployment is still running.",
        ));
    }
    backups::ensure_idle(&mut tx, app).await?;
    backups::ensure_restored(&mut tx, app).await?;
    let cipher = seal(state, app, "source", &source)?;
    let revision = Uuid::new_v4();
    sqlx::query("INSERT INTO application_git_sources(application_id,repository,branch,config_cipher,revision,configured_by,connection_id) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(application_id) DO UPDATE SET enabled=true,repository=EXCLUDED.repository,branch=EXCLUDED.branch,config_cipher=EXCLUDED.config_cipher,revision=EXCLUDED.revision,auto_deploy=false,pending_delivery=NULL,configured_by=EXCLUDED.configured_by,connection_id=EXCLUDED.connection_id").bind(app).bind(&source.repository).bind(sha).bind(cipher).bind(revision).bind(id.user_id).bind(source.connection_id).execute(&mut *tx).await?;
    let deployment = Uuid::new_v4();
    sqlx::query("INSERT INTO deployments(id,application_id,requested_by,requested_by_name,image,container_port,env_cipher,service_kind,worker_mode,service_cipher,trigger_kind,trigger_sender) SELECT $1,id,$2,$3,image,container_port,env_cipher,service_kind,worker_mode,service_cipher,'webhook','PR preview' FROM applications WHERE id=$4").bind(deployment).bind(id.user_id).bind(id.name).bind(app).execute(&mut *tx).await?;
    super::super::shared_environment::snapshot(state, &mut tx, app, deployment).await?;
    snapshot(&mut tx, app, deployment).await?;
    quotas::check(state, &mut tx, reserved).await?;
    sqlx::query("UPDATE github_previews SET status='active',message='Preview deployment queued. Check the preview service for deployment status and domain.',updated_at=now() WHERE id=$1").bind(preview).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_forks_and_accepts_only_trusted_pr_heads() {
        let mut v = json!({"number":12,"action":"opened","repository":{"full_name":"owner/repo"},"pull_request":{"title":"demo","draft":false,"base":{"ref":"main","repo":{"full_name":"owner/repo"}},"head":{"sha":"a".repeat(40),"repo":{"full_name":"fork/repo"}}}});
        assert!(payload(&v, "owner/repo", "main").unwrap().is_none());
        v["pull_request"]["head"]["repo"]["full_name"] = json!("owner/repo");
        assert_eq!(payload(&v, "owner/repo", "main").unwrap().unwrap().0, 12);
        v["action"] = json!("labeled");
        assert!(payload(&v, "owner/repo", "main").unwrap().is_none());
    }
}

#[cfg(test)]
mod integration {
    use super::*;
    use crate::deployments::test_support::*;
    use futures_util::FutureExt;
    use std::panic::AssertUnwindSafe;
    async fn event(f: &Fixture, secret: &str, delivery: Uuid, value: Value) -> Reply {
        let bytes = value.to_string();
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(bytes.as_bytes());
        call(
            &f.app,
            "POST",
            &format!("/api/v1/webhooks/github/{}", f.service),
            "",
            Value::String(bytes),
            &[
                (
                    "x-hub-signature-256",
                    format!("sha256={}", hex::encode(mac.finalize().into_bytes())),
                ),
                ("x-github-event", "pull_request".into()),
                ("x-github-delivery", delivery.to_string()),
            ],
            false,
        )
        .await
    }
    #[tokio::test]
    #[ignore = "requires own PostgreSQL and Docker; no external GitHub requests"]
    async fn signed_previews_are_isolated_pinned_deduplicated_and_cleaned() {
        let f = Fixture::new().await;
        let result=AssertUnwindSafe(async{
   let base=format!("/api/v1/services/{}",f.service);
   assert_eq!(f.request("POST",&format!("{base}/environment"),json!({"environment":"PRODUCTION_SECRET=do-not-copy"})).await.status,StatusCode::NO_CONTENT);
   assert_eq!(f.request("POST",&format!("{base}/source"),json!({"mode":"github","repository":"owner/repo","branch":"main","dockerfile":"Dockerfile","context":".","token":"private-download-token","auto_deploy":false})).await.status,StatusCode::NO_CONTENT);
   let secret=f.request("POST",&format!("{base}/source/webhook-secret"),json!({})).await.body["secret"].as_str().unwrap().to_owned();
   assert_eq!(f.request("POST",&format!("{base}/previews"),json!({"enabled":true})).await.status,StatusCode::NO_CONTENT);
   let mut value=json!({"number":17,"action":"opened","repository":{"full_name":"owner/repo"},"pull_request":{"title":"Preview demo","draft":false,"base":{"ref":"main","repo":{"full_name":"owner/repo"}},"head":{"sha":"a".repeat(40),"repo":{"full_name":"fork/repo"}}},"sender":{"login":"contributor"}});
   assert_eq!(event(&f,&secret,Uuid::new_v4(),value.clone()).await.body["status"],"ignored");
   value["pull_request"]["head"]["repo"]["full_name"]=json!("owner/repo");let delivery=Uuid::new_v4();
   assert_eq!(event(&f,&secret,delivery,value.clone()).await.status,StatusCode::ACCEPTED);
   assert_eq!(event(&f,&secret,delivery,value.clone()).await.body["status"],"duplicate");
   let mut conn=f.state.pool.acquire().await.unwrap();cycle(&f.state,&mut conn).await.unwrap();
   let (preview,app,environment):(Uuid,Uuid,Uuid)=sqlx::query_as("SELECT id,service_id,environment_id FROM github_previews WHERE template_id=$1").bind(f.service).fetch_one(&mut *conn).await.unwrap();
   let env:Option<Vec<u8>>=sqlx::query_scalar("SELECT env_cipher FROM applications WHERE id=$1").bind(app).fetch_one(&mut *conn).await.unwrap();assert!(decrypt(&f.state,app,env.as_deref()).unwrap().is_empty());
   assert!(application_runtime::load(&f.state,app).await.unwrap().storage.is_none());
   let cipher:Vec<u8>=sqlx::query_scalar("SELECT source_cipher FROM deployments WHERE application_id=$1").bind(app).fetch_one(&mut *conn).await.unwrap();let source:Source=open(&f.state,app,"source",&cipher).unwrap();assert_eq!(source.branch,"a".repeat(40));assert_eq!(source.token.as_deref(),Some("private-download-token"));
   let count:i64=sqlx::query_scalar("SELECT count(*) FROM application_domains WHERE application_id=$1").bind(app).fetch_one(&mut *conn).await.unwrap();assert_eq!(count,0);
   assert_eq!(f.request("POST",&format!("{base}/source"),json!({"mode":"image"})).await.status,StatusCode::UNPROCESSABLE_ENTITY);
   sqlx::query("UPDATE deployments SET status='failed' WHERE application_id=$1").bind(app).execute(&mut *conn).await.unwrap();
   value["action"]=json!("closed");event(&f,&secret,Uuid::new_v4(),value).await;
   cycle(&f.state,&mut conn).await.unwrap();
   let status:String=sqlx::query_scalar("SELECT status FROM github_previews WHERE id=$1").bind(preview).fetch_one(&mut *conn).await.unwrap();assert_eq!(status,"closed");
   let remains:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM applications WHERE id=$1) OR EXISTS(SELECT 1 FROM environments WHERE id=$2)").bind(app).bind(environment).fetch_one(&mut *conn).await.unwrap();assert!(!remains);
   drop(conn);
  }).catch_unwind().await;
        f.finish().await;
        if let Err(e) = result {
            std::panic::resume_unwind(e)
        }
    }
}
