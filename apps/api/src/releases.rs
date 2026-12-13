//! Read-only stable-release discovery. Never downloads or executes update code.
use axum::{Extension, Json};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::{Mutex, Notify, watch},
    time::Instant,
};

use crate::{ApiError, auth::Identity};

const INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
const ENDPOINT: &str = "https://api.github.com/repos/eci4ever/ferrix/releases/latest";
const REPOSITORY: &str = "https://github.com/eci4ever/ferrix";
const BODY_LIMIT: usize = 256 * 1024;

#[derive(Clone, Default, Serialize)]
pub(crate) struct ReleaseStatus {
    pub(crate) current_version: &'static str,
    pub(crate) latest_version: Option<String>,
    pub(crate) update_available: bool,
    release_notes_url: Option<String>,
    upgrade_guide_url: String,
    pub(crate) checked_at: Option<DateTime<Utc>>,
    pub(crate) check_failed: bool,
}

impl ReleaseStatus {
    fn initial() -> Self {
        Self {
            current_version: env!("CARGO_PKG_VERSION"),
            upgrade_guide_url: format!(
                "{REPOSITORY}/blob/main/docs/production.md#operate-and-update"
            ),
            ..Self::default()
        }
    }

    fn apply(&mut self, release: GithubRelease) -> Result<(), &'static str> {
        if release.draft || release.prerelease {
            return Err("Expected a published stable release");
        }
        let latest = stable_version(&release.tag_name).ok_or("Invalid stable release version")?;
        let current = stable_version(self.current_version).ok_or("Invalid running version")?;
        // Construct links from our fixed repository, never from untrusted response URLs.
        self.release_notes_url = Some(format!("{REPOSITORY}/releases/tag/{}", release.tag_name));
        self.upgrade_guide_url = format!(
            "{REPOSITORY}/blob/{}/docs/production.md#operate-and-update",
            release.tag_name
        );
        self.latest_version = Some(release.tag_name.trim_start_matches('v').to_owned());
        self.update_available = latest > current;
        self.checked_at = Some(Utc::now());
        self.check_failed = false;
        Ok(())
    }
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
}

// Only canonical stable MAJOR.MINOR.PATCH versions are eligible for notification.
fn stable_version(tag: &str) -> Option<(u64, u64, u64)> {
    let mut parts = tag.strip_prefix('v').unwrap_or(tag).split('.');
    let mut number = || {
        let value = parts.next()?;
        if value.is_empty()
            || !value.bytes().all(|byte| byte.is_ascii_digit())
            || (value.len() > 1 && value.starts_with('0'))
        {
            return None;
        }
        value.parse::<u64>().ok()
    };
    let version = (number()?, number()?, number()?);
    parts.next().is_none().then_some(version)
}

// One installation-wide gate serializes scheduled/manual checks and bounds GitHub traffic.
#[derive(Clone)]
pub(crate) struct Checker(Arc<CheckerInner>);
struct CheckerInner {
    sender: watch::Sender<ReleaseStatus>,
    gate: Mutex<Gate>,
    reschedule: Notify,
}
struct Gate {
    attempted: Option<Instant>,
    next: Instant,
    limited: bool,
}
const MANUAL_INTERVAL: Duration = Duration::from_secs(30);

impl Checker {
    pub(crate) fn new() -> Self {
        Self(Arc::new(CheckerInner {
            sender: watch::channel(ReleaseStatus::initial()).0,
            gate: Mutex::new(Gate {
                attempted: None,
                next: Instant::now(),
                limited: false,
            }),
            reschedule: Notify::new(),
        }))
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<ReleaseStatus> {
        self.0.sender.subscribe()
    }

    pub(crate) fn start(self) {
        tokio::spawn(async move { self.run(ENDPOINT).await });
    }

    async fn run(&self, endpoint: &str) {
        loop {
            let next = self.0.gate.lock().await.next;
            tokio::select! {
                _ = self.0.sender.closed() => break,
                _ = self.0.reschedule.notified() => continue,
                _ = tokio::time::sleep_until(next) => { let _ = self.refresh(false, endpoint).await; }
            }
        }
    }

    async fn refresh(&self, manual: bool, endpoint: &str) -> Result<ReleaseStatus, ApiError> {
        use axum::http::StatusCode;
        let mut gate = self.0.gate.try_lock().map_err(|_| {
            ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "A release check is already running. Try again shortly.",
            )
        })?;
        if gate.limited && Instant::now() < gate.next {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "GitHub rate limit reached. Ferrix will retry automatically.",
            ));
        }
        if !manual && Instant::now() < gate.next {
            return Ok(self.0.sender.borrow().clone());
        }
        if manual
            && gate
                .attempted
                .is_some_and(|at| at.elapsed() < MANUAL_INTERVAL)
        {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Please wait 30 seconds between release checks.",
            ));
        }
        gate.attempted = Some(Instant::now());
        let mut retry = None;
        let result = async {
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .redirect(reqwest::redirect::Policy::none())
                .user_agent(concat!("Ferrix/", env!("CARGO_PKG_VERSION")))
                .build()
                .map_err(|error| error.to_string())?;
            let release = match fetch(&client, endpoint).await? {
                Fetch::Release(release) => release,
                Fetch::Limited(delay) => {
                    retry = Some(delay);
                    return Err(format!("GitHub rate limit, retry in {}s", delay.as_secs()));
                }
            };
            let mut next = self.0.sender.borrow().clone();
            next.apply(release).map_err(str::to_owned)?;
            Ok::<_, String>(next)
        }
        .await;
        gate.limited = retry.is_some();
        gate.next = Instant::now() + retry.unwrap_or(INTERVAL);
        if manual {
            self.0.reschedule.notify_one();
        }
        match result {
            Ok(next) => {
                self.0.sender.send_replace(next);
            }
            Err(error) => {
                tracing::warn!(%error, "Stable release check failed; retaining cached release");
                self.0
                    .sender
                    .send_modify(|status| status.check_failed = true);
            }
        }
        Ok(self.0.sender.borrow().clone())
    }
}

pub(crate) async fn check(
    Extension(checker): Extension<Checker>,
    identity: Identity,
) -> Result<Json<ReleaseStatus>, ApiError> {
    identity.admin()?;
    Ok(Json(checker.refresh(true, ENDPOINT).await?))
}

enum Fetch {
    Release(GithubRelease),
    Limited(Duration),
}

fn rate_limit_delay(
    status: reqwest::StatusCode,
    headers: &reqwest::header::HeaderMap,
    now: i64,
) -> Option<Duration> {
    use reqwest::StatusCode;
    let number = |name: &str| headers.get(name)?.to_str().ok()?.parse::<u64>().ok();
    let exhausted = number("x-ratelimit-remaining") == Some(0);
    let retry = number("retry-after");
    if status != StatusCode::TOO_MANY_REQUESTS
        && !(status == StatusCode::FORBIDDEN && (exhausted || retry.is_some()))
    {
        return None;
    }
    // A secondary limit can have a nonzero remaining quota and an unrelated reset.
    let reset = number("x-ratelimit-reset")
        .filter(|_| exhausted)
        .map(|epoch| epoch.saturating_sub(now.max(0) as u64).saturating_add(1));
    let seconds = retry.max(reset).unwrap_or(300).clamp(60, 86400);
    Some(Duration::from_secs(seconds))
}

async fn fetch(client: &reqwest::Client, endpoint: &str) -> Result<Fetch, String> {
    let response = client
        .get(endpoint)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2026-03-10")
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if let Some(delay) = rate_limit_delay(
        response.status(),
        response.headers(),
        Utc::now().timestamp(),
    ) {
        return Ok(Fetch::Limited(delay));
    }
    let mut response = response
        .error_for_status()
        .map_err(|error| error.to_string())?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        if chunk.len() > BODY_LIMIT.saturating_sub(body.len()) {
            return Err("Release response exceeded size limit".into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body)
        .map(Fetch::Release)
        .map_err(|error| error.to_string())
}

pub(crate) async fn get(
    Extension(cache): Extension<watch::Receiver<ReleaseStatus>>,
    identity: Identity,
) -> Result<Json<ReleaseStatus>, ApiError> {
    identity.admin()?;
    Ok(Json(cache.borrow().clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str) -> GithubRelease {
        GithubRelease {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
        }
    }

    #[test]
    fn compares_stable_versions_numerically_and_ignores_non_stable_tags() {
        assert!(stable_version("v0.10.0") > stable_version("0.9.9"));
        for tag in [
            "v0.2.3-rc.1",
            "v0.2.3+build",
            "01.2.3",
            "1.2",
            "1.2.3.4",
            "1.2./evil",
            "1.2.+3",
        ] {
            assert!(stable_version(tag).is_none(), "{tag}");
        }
        let mut status = ReleaseStatus::initial();
        status.current_version = "0.2.2";
        status.apply(release("v0.2.3")).unwrap();
        assert!(status.update_available);
        assert!(status.checked_at.is_some());
        assert_eq!(
            status.release_notes_url.as_deref(),
            Some("https://github.com/eci4ever/ferrix/releases/tag/v0.2.3")
        );
        status.apply(release("v0.2.2")).unwrap();
        assert!(!status.update_available);
        status.apply(release("v0.2.1")).unwrap();
        assert!(!status.update_available);
    }

    #[test]
    fn invalid_or_unpublished_release_preserves_previous_success() {
        let mut status = ReleaseStatus::initial();
        status.apply(release("v99.0.0")).unwrap();
        let checked_at = status.checked_at;
        for invalid in [
            release("v99.0.1-beta"),
            GithubRelease {
                draft: true,
                ..release("v99.0.1")
            },
            GithubRelease {
                prerelease: true,
                ..release("v99.0.1")
            },
        ] {
            assert!(status.apply(invalid).is_err());
            assert_eq!(status.latest_version.as_deref(), Some("99.0.0"));
            assert_eq!(status.checked_at, checked_at);
        }
        assert_eq!(INTERVAL, Duration::from_secs(21_600));
    }

    #[tokio::test]
    async fn handles_github_success_rate_limits_and_oversized_responses() {
        use axum::{Router, routing::get};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new()
            .route("/latest", get(|| async { Json(serde_json::json!({"tag_name":"v99.0.0", "draft":false, "prerelease":false})) }))
            .route("/limited", get(|| async { axum::http::StatusCode::TOO_MANY_REQUESTS }))
            .route("/large", get(|| async { "x".repeat(BODY_LIMIT + 1) }))
            .route("/invalid", get(|| async { "invalid json" }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::new();
        let mut status = ReleaseStatus::initial();
        let Fetch::Release(latest) = fetch(&client, &format!("{base}/latest")).await.unwrap()
        else {
            panic!()
        };
        status.apply(latest).unwrap();
        assert!(matches!(
            fetch(&client, &format!("{base}/limited")).await,
            Ok(Fetch::Limited(_))
        ));
        let checked_at = status.checked_at;
        for path in ["large", "invalid"] {
            assert!(fetch(&client, &format!("{base}/{path}")).await.is_err());
            // A failed fetch never replaces the last confirmed cache entry.
            assert_eq!(status.latest_version.as_deref(), Some("99.0.0"));
            assert_eq!(status.checked_at, checked_at);
        }
        server.abort();
    }

    #[tokio::test]
    async fn manual_checks_refresh_shared_cache_and_throttle_failures_and_overlap() {
        use axum::{Router, routing::get};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new()
            .route("/latest", get(|| async { Json(serde_json::json!({"tag_name":"v99.0.0", "draft":false, "prerelease":false})) }))
            .route("/failed", get(|| async { axum::http::StatusCode::BAD_GATEWAY }));
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let checker = Checker::new();
        let cache = checker.subscribe();
        let status = checker
            .refresh(true, &format!("{base}/latest"))
            .await
            .unwrap();
        assert!(status.update_available);
        assert_eq!(cache.borrow().latest_version.as_deref(), Some("99.0.0"));
        let checked_at = status.checked_at;
        assert_eq!(
            checker
                .refresh(true, &format!("{base}/failed"))
                .await
                .err()
                .unwrap()
                .0,
            axum::http::StatusCode::TOO_MANY_REQUESTS
        );
        let mut gate = checker.0.gate.lock().await;
        assert_eq!(
            checker
                .refresh(true, &format!("{base}/latest"))
                .await
                .err()
                .unwrap()
                .0,
            axum::http::StatusCode::TOO_MANY_REQUESTS
        );
        gate.attempted = Some(Instant::now() - MANUAL_INTERVAL);
        drop(gate);
        let status = checker
            .refresh(true, &format!("{base}/failed"))
            .await
            .unwrap();
        assert!(status.check_failed);
        assert_eq!(status.checked_at, checked_at);
        assert_eq!(cache.borrow().latest_version.as_deref(), Some("99.0.0"));
        assert_eq!(
            checker
                .refresh(true, &format!("{base}/latest"))
                .await
                .err()
                .unwrap()
                .0,
            axum::http::StatusCode::TOO_MANY_REQUESTS
        );
        checker.0.gate.lock().await.attempted = Some(Instant::now() - MANUAL_INTERVAL);
        assert!(
            !checker
                .refresh(true, &format!("{base}/latest"))
                .await
                .unwrap()
                .check_failed
        );
        server.abort();
    }

    #[test]
    fn distinguishes_rate_limits_from_permission_failures() {
        use reqwest::{StatusCode, header::HeaderMap};
        let mut h = HeaderMap::new();
        let delay = |h: &HeaderMap| rate_limit_delay(StatusCode::FORBIDDEN, h, 1000);
        assert_eq!(delay(&h), None);
        assert_eq!(
            rate_limit_delay(StatusCode::TOO_MANY_REQUESTS, &h, 1000),
            Some(Duration::from_secs(300))
        );
        h.insert("x-ratelimit-reset", "1500".parse().unwrap());
        h.insert("x-ratelimit-remaining", "9".parse().unwrap());
        assert_eq!(delay(&h), None);
        h.insert("retry-after", "120".parse().unwrap());
        assert_eq!(delay(&h), Some(Duration::from_secs(120)));
        h.insert("x-ratelimit-remaining", "0".parse().unwrap());
        assert_eq!(delay(&h), Some(Duration::from_secs(501)));
        assert_eq!(rate_limit_delay(StatusCode::OK, &h, 1000), None);
        h.insert("retry-after", "invalid".parse().unwrap());
        h.insert("x-ratelimit-reset", "900".parse().unwrap());
        assert_eq!(delay(&h), Some(Duration::from_secs(60)));
    }

    #[tokio::test]
    async fn manual_limit_blocks_both_paths_then_worker_recovers_cached_release() {
        use axum::{Router, routing::get};
        use std::sync::atomic::{AtomicUsize, Ordering};
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/latest", listener.local_addr().unwrap());
        let app = Router::new().route(
            "/latest",
            get(move || async move {
                use axum::response::IntoResponse;
                if count.fetch_add(1, Ordering::SeqCst) == 1 {
                    return (
                        axum::http::StatusCode::FORBIDDEN,
                        [("x-ratelimit-remaining", "0"), ("retry-after", "120")],
                    )
                        .into_response();
                }
                Json(serde_json::json!({"tag_name":"v99.0.0","draft":false,"prerelease":false}))
                    .into_response()
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let checker = Checker::new();
        let mut cache = checker.subscribe();
        let worker = checker.clone();
        let url = endpoint.clone();
        let task = tokio::spawn(async move { worker.run(&url).await });
        let timeout = Duration::from_secs(5);
        tokio::time::timeout(timeout, cache.changed())
            .await
            .unwrap()
            .unwrap();
        let checked = cache.borrow_and_update().checked_at.unwrap();
        checker.0.gate.lock().await.attempted = Some(Instant::now() - MANUAL_INTERVAL);
        let stale = checker.refresh(true, &endpoint).await.unwrap();
        assert!(stale.check_failed);
        assert_eq!(stale.latest_version.as_deref(), Some("99.0.0"));
        assert_eq!(stale.checked_at, Some(checked));
        cache.borrow_and_update();
        checker.0.gate.lock().await.attempted = None;
        for manual in [true, false] {
            assert_eq!(
                checker.refresh(manual, &endpoint).await.err().unwrap().0,
                axum::http::StatusCode::TOO_MANY_REQUESTS
            );
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        // Simulate the end of the upstream window without a real two-minute delay.
        checker.0.gate.lock().await.next = Instant::now();
        checker.0.reschedule.notify_one();
        tokio::time::timeout(timeout, cache.changed())
            .await
            .unwrap()
            .unwrap();
        assert!(!cache.borrow().check_failed);
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        drop(cache);
        tokio::time::timeout(timeout, task).await.unwrap().unwrap();
        server.abort();
    }

    #[tokio::test]
    async fn only_platform_admin_can_read_release_status() {
        let (_, cache) = watch::channel(ReleaseStatus::initial());
        let mut identity = Identity {
            session_id: uuid::Uuid::nil(),
            user_id: uuid::Uuid::nil(),
            name: "Test".into(),
            email: "test@example.com".into(),
            system_role: "user".into(),
            organization_id: uuid::Uuid::nil(),
            organization_name: "Test".into(),
            role: "owner".into(),
            authenticated_at: Utc::now(),
            expires_at: Utc::now(),
        };
        assert_eq!(
            get(Extension(cache.clone()), identity.clone())
                .await
                .err()
                .unwrap()
                .0,
            axum::http::StatusCode::FORBIDDEN
        );
        let checker = Checker::new();
        assert_eq!(
            check(Extension(checker.clone()), identity.clone())
                .await
                .err()
                .unwrap()
                .0,
            axum::http::StatusCode::FORBIDDEN
        );
        assert!(checker.0.gate.lock().await.attempted.is_none());
        identity.system_role = "admin".into();
        // An admin reaches the gate; no external request is needed in this permission test.
        checker.0.gate.lock().await.attempted = Some(Instant::now());
        assert_eq!(
            check(Extension(checker), identity.clone())
                .await
                .err()
                .unwrap()
                .0,
            axum::http::StatusCode::TOO_MANY_REQUESTS
        );
        assert!(get(Extension(cache), identity).await.is_ok());
    }
}
