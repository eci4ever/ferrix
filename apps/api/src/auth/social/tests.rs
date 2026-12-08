use super::providers::{github_claims, validate_token};
use super::*;
use crate::deployments::test_support::{Fixture, call};
use jsonwebtoken::{Algorithm, jwk::JwkSet};

#[test]
fn google_requires_signature_issuer_audience_nonce_and_verified_email() {
    let keys: JwkSet = serde_json::from_str(include_str!("test-jwks.json")).unwrap();
    let key = jsonwebtoken::EncodingKey::from_rsa_pem(include_bytes!(
        "../../deployments/github/fixtures/app-test-key.pem"
    ))
    .unwrap();
    let mut header = jsonwebtoken::Header::new(Algorithm::RS256);
    header.kid = Some("test".into());
    let now = Utc::now().timestamp();
    let claims = json!({"sub":"stable-subject","email":"user@example.com","email_verified":true,"nonce":"test-nonce","iat":now,"exp":now+300,"aud":"test-client","iss":"https://accounts.google.com"});
    let check = |claims: &Value| {
        validate_token(
            &jsonwebtoken::encode(&header, claims, &key).unwrap(),
            &keys,
            "test-client",
            &digest("test-nonce"),
        )
        .is_ok()
    };
    assert!(check(&claims));
    for (field, value) in [
        ("sub", json!("")),
        ("email_verified", json!(false)),
        ("nonce", json!("wrong")),
        ("iat", json!(now + 600)),
        ("exp", json!(now - 300)),
        ("aud", json!("wrong")),
        ("iss", json!("https://attacker.invalid")),
        ("azp", json!("wrong")),
        ("email", json!("invalid")),
    ] {
        let mut changed = claims.clone();
        changed[field] = value;
        assert!(!check(&changed), "accepted {field}");
    }
    for field in [
        "exp",
        "iss",
        "aud",
        "sub",
        "iat",
        "nonce",
        "email",
        "email_verified",
    ] {
        let mut missing = claims.clone();
        missing.as_object_mut().unwrap().remove(field);
        assert!(!check(&missing), "accepted missing {field}");
    }
    for field in ["iss", "aud"] {
        for value in [Value::Null, json!(123), json!(true), json!({}), json!([])] {
            let mut malformed = claims.clone();
            malformed[field] = value;
            assert!(!check(&malformed), "accepted malformed {field}");
        }
    }
    let mut issuer_array = claims.clone();
    issuer_array["iss"] = json!(["https://accounts.google.com"]);
    assert!(!check(&issuer_array));
    let mut audiences = claims.clone();
    audiences["aud"] = json!(["test-client", "another-client"]);
    assert!(!check(&audiences));
    audiences["azp"] = json!("test-client");
    assert!(check(&audiences));
    let token = jsonwebtoken::encode(
        &jsonwebtoken::Header::new(Algorithm::HS256),
        &claims,
        &jsonwebtoken::EncodingKey::from_secret(b"test"),
    )
    .unwrap();
    assert!(validate_token(&token, &keys, "test-client", &digest("test-nonce")).is_err());
    assert!(validate_token("malformed", &keys, "test-client", &digest("test-nonce")).is_err());
}
#[test]
fn github_requires_stable_numeric_id_and_verified_primary_email() {
    let emails = json!([{"email":"private@example.com","primary":true,"verified":true}]);
    let claims = github_claims(
        &json!({"id":123,"login":"renameable-name","email":null}),
        &emails,
    )
    .unwrap();
    assert_eq!(claims.sub, "123");
    assert_eq!(claims.email, "private@example.com");
    for user in [
        json!({"id":0}),
        json!({"id":-1}),
        json!({"id":"123"}),
        json!({"login":"123"}),
    ] {
        assert!(github_claims(&user, &emails).is_err());
    }
    for emails in [
        json!([]),
        json!([{"email":"user@example.com","primary":true,"verified":false}]),
        json!([{"email":"user@example.com","primary":false,"verified":true}]),
        json!([{"email":"invalid","primary":true,"verified":true}]),
    ] {
        assert!(github_claims(&json!({"id":123}), &emails).is_err());
    }
}
fn headers(cookie: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(header::COOKIE, cookie.parse().unwrap());
    headers
}
async fn configure(f: &Fixture) {
    let response=f.request("POST","/api/v1/auth/platform-settings/social",json!({"revision":0,"values":{"google_enabled":true,"github_enabled":true,"google_client_id":"test.apps.googleusercontent.com","google_client_secret":"disposable-google","github_client_id":"test-github","github_client_secret":"disposable-github"}})).await;
    assert_eq!(response.status, StatusCode::NO_CONTENT, "{}", response.body);
}
async fn flow(f: &Fixture, provider: Provider, link: bool) -> (Flow, HeaderMap) {
    let path = format!(
        "/api/v1/auth/social/{}/{}",
        provider.name(),
        if link { "link" } else { "start" }
    );
    let reply = call(
        &f.app,
        "POST",
        &path,
        if link { &f.cookie } else { "" },
        json!({}),
        &[],
        true,
    )
    .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert_eq!(reply.headers[header::CACHE_CONTROL], "no-store");
    let url = url::Url::parse(reply.body["url"].as_str().unwrap()).unwrap();
    assert_eq!(
        url.host_str(),
        Some(match provider {
            Provider::Google => "accounts.google.com",
            Provider::Github => "github.com",
        })
    );
    let pairs: std::collections::HashMap<_, _> = url.query_pairs().collect();
    assert_eq!(pairs["code_challenge_method"], "S256");
    assert_eq!(pairs["redirect_uri"], provider.callback(&f.state));
    let proof = reply.headers[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let browser = headers(&format!("{proof}; {}", if link { &f.cookie } else { "" }));
    let state = &pairs["state"];
    assert!(
        consume(&f.state, &HeaderMap::new(), provider, state)
            .await
            .is_err()
    );
    let other = if provider == Provider::Google {
        Provider::Github
    } else {
        Provider::Google
    };
    assert!(consume(&f.state, &browser, other, state).await.is_err());
    let flow = consume(&f.state, &browser, provider, state).await.unwrap();
    let verifier = security::decrypt(&f.state, flow.id, &flow.verifier_cipher).unwrap();
    assert_ne!(flow.verifier_cipher, verifier);
    assert_eq!(
        pairs["code_challenge"],
        URL_SAFE_NO_PAD.encode(Sha256::digest(&verifier))
    );
    assert!(consume(&f.state, &browser, provider, state).await.is_err());
    (flow, browser)
}
fn identity(subject: &str) -> VerifiedAccount {
    VerifiedAccount {
        sub: subject.into(),
        email: "git-owner@example.com".into(),
    }
}

#[tokio::test]
#[ignore = "requires current user's PostgreSQL"]
async fn postgres_social_link_login_revocation_and_permissions() {
    let f = Fixture::new().await;
    configure(&f).await;
    let settings = f
        .request("GET", "/api/v1/auth/platform-settings", Value::Null)
        .await;
    let output = settings.body.to_string();
    assert!(!output.contains("disposable-google"));
    assert!(!output.contains("disposable-github"));
    for provider in [Provider::Google, Provider::Github] {
        // A provider email matching a Ferrix email never auto-links or creates a user.
        let (login, browser) = flow(&f, provider, false).await;
        assert!(
            finish(
                &f.state,
                &browser,
                provider,
                &login,
                &identity("same-subject")
            )
            .await
            .is_err()
        );
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM auth_users")
            .fetch_one(&f.state.pool)
            .await
            .unwrap();
        assert_eq!(count, 1);
        let anonymous = call(
            &f.app,
            "GET",
            "/api/v1/auth/social/accounts",
            "",
            Value::Null,
            &[],
            false,
        )
        .await;
        assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
        let denied = call(
            &f.app,
            "POST",
            &format!("/api/v1/auth/social/{}/link", provider.name()),
            &f.cookie,
            json!({}),
            &[],
            false,
        )
        .await;
        assert_eq!(denied.status, StatusCode::FORBIDDEN);
        let (link, browser) = flow(&f, provider, true).await;
        let response = finish(
            &f.state,
            &browser,
            provider,
            &link,
            &identity("same-subject"),
        )
        .await
        .unwrap();
        assert_eq!(
            response.headers()[header::LOCATION],
            "/security?social=linked"
        );
        let (duplicate, browser) = flow(&f, provider, true).await;
        assert!(
            finish(
                &f.state,
                &browser,
                provider,
                &duplicate,
                &identity("other-subject")
            )
            .await
            .is_err()
        );
        let (login, browser) = flow(&f, provider, false).await;
        let response = finish(
            &f.state,
            &browser,
            provider,
            &login,
            &identity("same-subject"),
        )
        .await
        .unwrap();
        let social_cookie = response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .to_owned();
        let signed = sessions::resolve(&f.state, &headers(&social_cookie))
            .await
            .unwrap();
        assert_eq!(signed.user_id, f.user);
        assert!(signed.fresh().is_err());
        let stale = call(
            &f.app,
            "POST",
            &format!("/api/v1/auth/social/{}/unlink", provider.name()),
            &social_cookie,
            json!({}),
            &[],
            true,
        )
        .await;
        assert_eq!(stale.status, StatusCode::UNAUTHORIZED);
        let response = f
            .request(
                "POST",
                &format!("/api/v1/auth/social/{}/unlink", provider.name()),
                json!({}),
            )
            .await;
        assert_eq!(response.status, StatusCode::NO_CONTENT);
        assert!(
            sessions::resolve(&f.state, &headers(&social_cookie))
                .await
                .is_err()
        );
        assert!(
            sessions::resolve(&f.state, &headers(&f.cookie))
                .await
                .is_ok()
        );
        let (login, browser) = flow(&f, provider, false).await;
        assert!(
            finish(
                &f.state,
                &browser,
                provider,
                &login,
                &identity("same-subject")
            )
            .await
            .is_err()
        );
    }
    let events: Vec<String> = sqlx::query_scalar(
        "SELECT action FROM auth_audit WHERE action LIKE 'google.%' OR action LIKE 'github.%'",
    )
    .fetch_all(&f.state.pool)
    .await
    .unwrap();
    for provider in ["google", "github"] {
        assert!(events.contains(&format!("{provider}.linked")));
        assert!(events.contains(&format!("{provider}.unlinked")));
    }
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires current user's PostgreSQL"]
async fn postgres_social_mfa_and_callback_guards() {
    let f = Fixture::new().await;
    configure(&f).await;
    for provider in [Provider::Google, Provider::Github] {
        let (link, browser) = flow(&f, provider, true).await;
        // The linking session must be the same live, recently verified session.
        assert!(
            finish(
                &f.state,
                &HeaderMap::new(),
                provider,
                &link,
                &identity("guard-subject")
            )
            .await
            .is_err()
        );
        sqlx::query("UPDATE auth_sessions SET authenticated_at=now()-interval '16 minutes' WHERE user_id=$1").bind(f.user).execute(&f.state.pool).await.unwrap();
        assert!(
            finish(
                &f.state,
                &browser,
                provider,
                &link,
                &identity("guard-subject")
            )
            .await
            .is_err()
        );
        sqlx::query("UPDATE auth_sessions SET authenticated_at=now() WHERE user_id=$1")
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
        finish(
            &f.state,
            &browser,
            provider,
            &link,
            &identity("guard-subject"),
        )
        .await
        .unwrap();
        let (login, browser) = flow(&f, provider, false).await;
        sqlx::query("UPDATE platform_settings SET revision=revision+1 WHERE section='social'")
            .execute(&f.state.pool)
            .await
            .unwrap();
        assert!(
            finish(
                &f.state,
                &browser,
                provider,
                &login,
                &identity("guard-subject")
            )
            .await
            .is_err()
        );
        let (login, browser) = flow(&f, provider, false).await;
        sqlx::query("UPDATE auth_users SET banned=true WHERE id=$1")
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
        assert!(
            finish(
                &f.state,
                &browser,
                provider,
                &login,
                &identity("guard-subject")
            )
            .await
            .is_err()
        );
        sqlx::query("UPDATE auth_users SET banned=false WHERE id=$1")
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
        // Use a disposable MFA secret and one-use recovery proof, never a live credential.
        let encrypted = security::encrypt(&f.state, f.user, b"12345678901234567890").unwrap();
        sqlx::query("INSERT INTO auth_mfa(user_id,secret,enabled) VALUES($1,$2,true) ON CONFLICT(user_id) DO UPDATE SET secret=$2,enabled=true").bind(f.user).bind(encrypted).execute(&f.state.pool).await.unwrap();
        sqlx::query("INSERT INTO auth_recovery_codes(user_id,code_hash) VALUES($1,$2)")
            .bind(f.user)
            .bind(digest("disposable-recovery"))
            .execute(&f.state.pool)
            .await
            .unwrap();
        let (login, browser) = flow(&f, provider, false).await;
        let response = finish(
            &f.state,
            &browser,
            provider,
            &login,
            &identity("guard-subject"),
        )
        .await
        .unwrap();
        assert_eq!(response.headers()[header::LOCATION], "/login?social=mfa");
        let proof = response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .to_owned();
        assert!(sessions::resolve(&f.state, &headers(&proof)).await.is_err());
        let failed = call(
            &f.app,
            "POST",
            "/api/v1/auth/sign-in/verify",
            &proof,
            json!({"code":"wrong"}),
            &[],
            true,
        )
        .await;
        assert_eq!(failed.status, StatusCode::UNAUTHORIZED);
        let verified = call(
            &f.app,
            "POST",
            "/api/v1/auth/sign-in/verify",
            &proof,
            json!({"code":"disposable-recovery"}),
            &[],
            true,
        )
        .await;
        assert_eq!(verified.status, StatusCode::OK, "{}", verified.body);
        let session = verified.headers[header::SET_COOKIE].to_str().unwrap();
        let id = sessions::resolve(&f.state, &headers(session))
            .await
            .unwrap();
        assert!(id.fresh().is_err());
        let method: String =
            sqlx::query_scalar("SELECT auth_method FROM auth_sessions WHERE id=$1")
                .bind(id.session_id)
                .fetch_one(&f.state.pool)
                .await
                .unwrap();
        assert_eq!(method, provider.name());
        let replay = call(
            &f.app,
            "POST",
            "/api/v1/auth/sign-in/verify",
            &proof,
            json!({"code":"disposable-recovery"}),
            &[],
            true,
        )
        .await;
        assert_ne!(replay.status, StatusCode::OK);
        // Unlink also cancels a pending social MFA challenge for this provider.
        let (login, browser) = flow(&f, provider, false).await;
        finish(
            &f.state,
            &browser,
            provider,
            &login,
            &identity("guard-subject"),
        )
        .await
        .unwrap();
        assert_eq!(
            f.request(
                "POST",
                &format!("/api/v1/auth/social/{}/unlink", provider.name()),
                json!({})
            )
            .await
            .status,
            StatusCode::NO_CONTENT
        );
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM auth_login_challenges WHERE user_id=$1 AND auth_method=$2",
        )
        .bind(f.user)
        .bind(provider.name())
        .fetch_one(&f.state.pool)
        .await
        .unwrap();
        assert_eq!(count, 0);
        sqlx::query("DELETE FROM auth_mfa WHERE user_id=$1")
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
    }
    let result = call(
        &f.app,
        "GET",
        "/api/v1/auth/social/github/callback?state=bad&code=secret-code&error=provider-details",
        "",
        Value::Null,
        &[],
        false,
    )
    .await;
    assert_eq!(result.status, StatusCode::SEE_OTHER);
    assert_eq!(result.headers[header::LOCATION], "/login?social=failed");
    assert_eq!(result.headers[header::REFERRER_POLICY], "no-referrer");
    assert!(
        result.headers[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .contains("Max-Age=0")
    );
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires current user's PostgreSQL"]
async fn postgres_social_role_isolation_expiry_and_config_validation() {
    let f = Fixture::new().await;
    let invalid=f.request("POST","/api/v1/auth/platform-settings/social",json!({"revision":0,"values":{"google_enabled":true,"google_client_id":"","github_client_id":""}})).await;
    assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
    configure(&f).await;
    let other = Uuid::new_v4();
    sqlx::query("INSERT INTO auth_users(id,name,email,password_hash) SELECT $1,'Other','other@example.com',password_hash FROM auth_users WHERE id=$2").bind(other).bind(f.user).execute(&f.state.pool).await.unwrap();
    sqlx::query("INSERT INTO auth_members(organization_id,user_id,role) VALUES($1,$2,'member')")
        .bind(f.org)
        .bind(other)
        .execute(&f.state.pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO auth_social_accounts(user_id,provider,subject,email) VALUES($1,'github','occupied','other@example.com')").bind(other).execute(&f.state.pool).await.unwrap();
    let key=f.request("POST","/api/v1/auth/api-keys",json!({"name":"Social boundary","scopes":["read"],"expires_in_days":1,"project_id":null})).await;
    assert_eq!(key.status, StatusCode::CREATED);
    let credential = key.body["key"].as_str().unwrap();
    let keyed = call(
        &f.app,
        "GET",
        "/api/v1/auth/social/accounts",
        "",
        Value::Null,
        &[("Authorization", format!("Bearer {credential}"))],
        false,
    )
    .await;
    assert_eq!(keyed.status, StatusCode::FORBIDDEN);
    // Identical subjects from different providers are separate identities.
    let (link, browser) = flow(&f, Provider::Google, true).await;
    finish(
        &f.state,
        &browser,
        Provider::Google,
        &link,
        &identity("occupied"),
    )
    .await
    .unwrap();
    for (system, role) in [
        ("admin", "owner"),
        ("user", "owner"),
        ("user", "admin"),
        ("user", "member"),
    ] {
        sqlx::query("UPDATE auth_users SET system_role=$1 WHERE id=$2")
            .bind(system)
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
        sqlx::query("UPDATE auth_members SET role=$1 WHERE user_id=$2")
            .bind(role)
            .bind(f.user)
            .execute(&f.state.pool)
            .await
            .unwrap();
        let own = f
            .request("GET", "/api/v1/auth/social/accounts", Value::Null)
            .await;
        assert_eq!(own.status, StatusCode::OK);
        assert_eq!(own.body["github"]["linked"], false);
        assert!(!own.body.to_string().contains("other@example.com"));
        if system != "admin" {
            assert_eq!(
                f.request("GET", "/api/v1/auth/platform-settings", Value::Null)
                    .await
                    .status,
                StatusCode::FORBIDDEN
            );
        }
        let (link, browser) = flow(&f, Provider::Github, true).await;
        assert!(
            finish(
                &f.state,
                &browser,
                Provider::Github,
                &link,
                &identity("occupied")
            )
            .await
            .is_err()
        );
        finish(
            &f.state,
            &browser,
            Provider::Github,
            &link,
            &identity(&format!("{system}-{role}")),
        )
        .await
        .unwrap();
        let unlinked = f
            .request("POST", "/api/v1/auth/social/github/unlink", json!({}))
            .await;
        assert_eq!(unlinked.status, StatusCode::NO_CONTENT);
    }
    let started = call(
        &f.app,
        "POST",
        "/api/v1/auth/social/google/start",
        "",
        json!({}),
        &[],
        true,
    )
    .await;
    let url = url::Url::parse(started.body["url"].as_str().unwrap()).unwrap();
    let value = url
        .query_pairs()
        .find(|(key, _)| key == "state")
        .unwrap()
        .1
        .into_owned();
    let proof = started.headers[header::SET_COOKIE].to_str().unwrap();
    sqlx::query("UPDATE auth_social_flows SET expires_at=now()-interval '1 second'")
        .execute(&f.state.pool)
        .await
        .unwrap();
    assert!(
        consume(&f.state, &headers(proof), Provider::Google, &value)
            .await
            .is_err()
    );
    let other_link: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM auth_social_accounts WHERE user_id=$1)")
            .bind(other)
            .fetch_one(&f.state.pool)
            .await
            .unwrap();
    assert!(other_link);
    f.finish().await;
}

#[tokio::test]
#[ignore = "requires current user's PostgreSQL"]
async fn postgres_social_callback_needs_only_one_pool_connection() {
    let f = Fixture::new().await;
    configure(&f).await;
    let namespace = f.schema.clone();
    let pool = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .acquire_timeout(std::time::Duration::from_millis(250))
        .after_connect(move |connection, _| {
            let query = format!("SET search_path TO {namespace}");
            Box::pin(async move {
                sqlx::query(&query).execute(connection).await?;
                Ok(())
            })
        })
        .connect(&std::env::var("FERRIX_TEST_DATABASE_URL").unwrap())
        .await
        .unwrap();
    let mut state = f.state.clone();
    state.pool = pool;
    for provider in [Provider::Google, Provider::Github] {
        let (link, browser) = flow(&f, provider, true).await;
        let linked = finish(
            &state,
            &browser,
            provider,
            &link,
            &identity("single-connection"),
        )
        .await
        .unwrap();
        assert_eq!(linked.status(), StatusCode::SEE_OTHER);
        let (login, browser) = flow(&f, provider, false).await;
        let signed_in = finish(
            &state,
            &browser,
            provider,
            &login,
            &identity("single-connection"),
        )
        .await
        .unwrap();
        assert_eq!(signed_in.status(), StatusCode::SEE_OTHER);
    }
    state.pool.close().await;
    f.finish().await;
}
