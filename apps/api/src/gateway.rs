mod names;
use crate::{ApiError, AppState};
use axum::{
    Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use bollard::models::{ContainerCreateBody, EndpointSettings};
pub use names::initialize_names;
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    time::Duration,
};
use uuid::Uuid;

#[derive(Clone, Default)]
pub struct GatewayConfig {
    suffix: Option<String>,
    port: u16,
    local: bool,
    https: bool,
    network: Option<String>,
    private_ip: Option<IpAddr>,
}
/// Mutable installation configuration; readers take one consistent snapshot.
#[derive(Default)]
pub struct Gateway(std::sync::RwLock<(i64, GatewayConfig)>);
impl Gateway {
    pub fn new(config: GatewayConfig) -> Self {
        Self(std::sync::RwLock::new((-1, config)))
    }
    pub(crate) fn snapshot(&self) -> GatewayConfig {
        self.0.read().expect("gateway lock").1.clone()
    }
    pub(crate) fn apply(&self, revision: i64, config: GatewayConfig) {
        let mut current = self.0.write().expect("gateway lock");
        if revision >= current.0 {
            *current = (revision, config);
        }
    }
    pub(crate) fn url(&self, resource: Resource) -> Option<String> {
        self.snapshot().url(resource)
    }
    pub(crate) fn resource(&self, host: &str) -> Option<Resource> {
        self.snapshot().resource(host)
    }
    pub(crate) fn named_url(&self, label: &str) -> Option<String> {
        self.snapshot().named_url(label)
    }
    pub(crate) fn automatic_label(&self, host: &str) -> Option<String> {
        self.snapshot().automatic_label(host).map(str::to_owned)
    }
    pub(crate) fn domain_target(&self) -> Option<(IpAddr, u16, bool, bool)> {
        self.snapshot().domain_target()
    }
    pub(crate) fn private_mode(&self) -> bool {
        self.snapshot().private_mode()
    }
    pub(crate) fn reserved_domain(&self, host: &str) -> bool {
        self.snapshot().reserved_domain(host)
    }
}
impl From<GatewayConfig> for std::sync::Arc<Gateway> {
    fn from(config: GatewayConfig) -> Self {
        std::sync::Arc::new(Gateway::new(config))
    }
}
#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct GatewaySettings {
    pub mode: String,
    pub public_ip: String,
    pub ingress_ip: String,
    pub domain_suffix: String,
    pub network: String,
    pub https: bool,
    pub http_port: u16,
    pub https_port: u16,
}
impl GatewaySettings {
    pub(crate) fn from_env() -> Self {
        let value = |key: &str| std::env::var(key).unwrap_or_default();
        let public_ip = value("FERRIX_PUBLIC_IP");
        let mut mode = value("FERRIX_AUTO_DOMAIN");
        if mode.is_empty() {
            mode = if public_ip.is_empty() {
                "off"
            } else {
                "sslip.io"
            }
            .into();
        }
        Self {
            mode,
            public_ip,
            ingress_ip: value("FERRIX_INGRESS_IP"),
            domain_suffix: std::env::var("FERRIX_DOMAIN_SUFFIX")
                .unwrap_or_else(|_| "home.arpa".into()),
            network: value("FERRIX_INGRESS_NETWORK"),
            https: value("FERRIX_WEBSITE_HTTPS") == "true",
            http_port: value("FERRIX_WEBSITE_HTTP_PORT").parse().unwrap_or(9080),
            https_port: value("FERRIX_WEBSITE_HTTPS_PORT").parse().unwrap_or(443),
        }
    }
    pub(crate) fn build(&self) -> Result<GatewayConfig, String> {
        if self.mode == "off" {
            return Ok(GatewayConfig::default());
        }
        if !["localhost", "sslip.io", "private", "tunnel"].contains(&self.mode.as_str()) {
            return Err("Choose a supported domain mode.".into());
        }
        if self.network.is_empty()
            || self.network.len() > 128
            || !self
                .network
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        {
            return Err("A valid project-owned ingress network is required.".into());
        }
        let local = self.mode == "localhost";
        let private_ip = if self.mode == "private" || self.mode == "tunnel" {
            let ip: IpAddr = self
                .ingress_ip
                .parse()
                .map_err(|_| "Enter the Caddy ingress IP address.")?;
            if ip.is_unspecified() || ip.is_multicast() {
                return Err("Enter a unicast ingress address.".into());
            }
            Some(ip)
        } else {
            None
        };
        let suffix = if local {
            "localhost".into()
        } else if self.mode == "sslip.io" {
            let ip: Ipv4Addr = self
                .public_ip
                .parse()
                .map_err(|_| "Enter a public IPv4 address.")?;
            if ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_multicast()
                || ip == Ipv4Addr::BROADCAST
            {
                return Err("Enter a public unicast IPv4 address.".into());
            }
            format!("{}.sslip.io", ip.to_string().replace('.', "-"))
        } else {
            let suffix = self.domain_suffix.to_ascii_lowercase();
            if suffix.len() > 200
                || !suffix.contains('.')
                || suffix.split('.').any(|s| {
                    s.is_empty()
                        || s.len() > 63
                        || s.starts_with('-')
                        || s.ends_with('-')
                        || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
            {
                return Err("Enter a valid domain suffix, without a wildcard or URL.".into());
            }
            suffix
        };
        let https = self.https || self.mode == "tunnel" || self.mode == "sslip.io";
        let port = if https {
            self.https_port
        } else {
            self.http_port
        };
        if port == 0 {
            return Err("Listener ports must be between 1 and 65535.".into());
        }
        Ok(GatewayConfig {
            suffix: Some(suffix),
            port,
            local,
            https,
            network: Some(self.network.clone()),
            private_ip,
        })
    }
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Resource {
    Application(Uuid),
}
impl GatewayConfig {
    pub fn from_env() -> Result<Self, String> {
        GatewaySettings::from_env().build()
    }
    pub(crate) fn url(&self, resource: Resource) -> Option<String> {
        Some(self.url_for_host(&self.hostname(resource)?))
    }
    fn url_for_host(&self, host: &str) -> String {
        let secure = (!self.local && self.private_ip.is_none()) || self.https;
        let scheme = if secure { "https" } else { "http" };
        let standard_port = if secure { 443 } else { 80 };
        if (self.local || self.private_ip.is_some()) && self.port != standard_port {
            format!("{scheme}://{host}:{}/", self.port)
        } else {
            format!("{scheme}://{host}/")
        }
    }

    pub(crate) fn named_url(&self, label: &str) -> Option<String> {
        let host = format!("{label}.{}", self.suffix.as_ref()?);
        Some(self.url_for_host(&host))
    }
    fn automatic_label<'a>(&self, host: &'a str) -> Option<&'a str> {
        let label = host.strip_suffix(&format!(".{}", self.suffix.as_ref()?))?;
        (!label.is_empty() && !label.contains('.')).then_some(label)
    }
    pub(crate) fn domain_target(&self) -> Option<(IpAddr, u16, bool, bool)> {
        let suffix = self.suffix.as_ref()?;
        let ip = if let Some(ip) = self.private_ip {
            ip
        } else if self.local {
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        } else {
            suffix
                .strip_suffix(".sslip.io")?
                .replace('-', ".")
                .parse()
                .ok()?
        };
        Some((
            ip,
            if self.local || self.private_ip.is_some() {
                self.port
            } else {
                443
            },
            (!self.local && self.private_ip.is_none()) || self.https,
            self.local,
        ))
    }
    #[cfg(test)]
    pub(crate) fn private_fixture() -> Self {
        Self {
            suffix: Some("home.arpa".into()),
            port: 8443,
            local: false,
            https: true,
            network: None,
            private_ip: Some("192.168.20.2".parse().unwrap()),
        }
    }
    pub(crate) fn private_mode(&self) -> bool {
        self.private_ip.is_some()
    }
    pub(crate) fn reserved_domain(&self, name: &str) -> bool {
        self.resource(name).is_some()
            || (!self.local
                && !self.private_mode()
                && self
                    .suffix
                    .as_ref()
                    .is_some_and(|suffix| name == suffix || name.ends_with(&format!(".{suffix}"))))
    }
    fn hostname(&self, resource: Resource) -> Option<String> {
        let (prefix, id) = match resource {
            Resource::Application(id) => ("app", id),
        };
        Some(format!(
            "{prefix}-{}.{}",
            id.simple(),
            self.suffix.as_ref()?
        ))
    }
    pub(crate) fn resource(&self, host: &str) -> Option<Resource> {
        let prefix = host.strip_suffix(&format!(".{}", self.suffix.as_ref()?))?;
        let (kind, id) = prefix.split_once('-')?;
        if id.len() != 32 {
            return None;
        }
        let id = Uuid::parse_str(id).ok()?;
        let resource = match kind {
            "app" => Resource::Application(id),
            _ => return None,
        };
        (self.hostname(resource).as_deref() == Some(host)).then_some(resource)
    }
}
fn unavailable() -> ApiError {
    ApiError(
        StatusCode::SERVICE_UNAVAILABLE,
        "Application is unavailable. Deploy or start it and check its automatic-domain network.",
    )
}
fn missing() -> ApiError {
    ApiError(StatusCode::NOT_FOUND, "Website not found.")
}
fn host(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::HOST)?
        .to_str()
        .ok()?
        .parse::<axum::http::uri::Authority>()
        .ok()
        .map(|a| a.host().trim_end_matches('.').to_ascii_lowercase())
}

pub fn public_router(state: AppState) -> Router {
    Router::new()
        .route("/_ferrix/route", get(route))
        .route("/_ferrix/tls-ask", get(tls_ask))
        .with_state(state)
}
async fn resolve_resource(state: &AppState, name: &str) -> Result<Option<Resource>, ApiError> {
    if let Some(resource) = state.gateway.resource(name) {
        return Ok(Some(resource));
    }
    if state.gateway.domain_target().is_none() {
        return Ok(None);
    }
    if let Some(label) = state.gateway.automatic_label(name) {
        let id: Option<Uuid> = sqlx::query_scalar("SELECT id FROM applications WHERE automatic_domain_label=$1 AND service_kind='application'")
            .bind(label).fetch_optional(&state.pool).await?;
        if let Some(id) = id {
            return Ok(Some(Resource::Application(id)));
        }
    }
    let id: Option<Uuid> = sqlx::query_scalar("SELECT application_id FROM application_domains WHERE hostname=$1 AND verified_at IS NOT NULL AND dns_status='ready'")
        .bind(name).fetch_optional(&state.pool).await?;
    Ok(id.map(Resource::Application))
}
async fn tls_ask(
    State(state): State<AppState>,
    Query(input): Query<HashMap<String, String>>,
) -> Result<StatusCode, ApiError> {
    let name = input.get("domain").ok_or_else(missing)?;
    let Some(Resource::Application(id)) = resolve_resource(&state, name).await? else {
        return Err(missing());
    };
    let allowed: bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM applications WHERE id=$1 AND service_kind='application' AND traffic_enabled AND active_container_id IS NOT NULL AND host_port IS NOT NULL)").bind(id).fetch_one(&state.pool).await?;
    if !allowed {
        return Err(missing());
    }
    Ok(StatusCode::NO_CONTENT)
}
async fn route(State(state): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let host = host(&headers).ok_or_else(missing)?;
    let upstream;
    let kind = if let Some(Resource::Application(id)) = resolve_resource(&state, &host).await? {
        let row:Option<(String,i32)>=sqlx::query_as("SELECT a.active_container_id,d.container_port FROM applications a JOIN deployments d ON d.id=a.active_deployment_id AND d.application_id=a.id WHERE a.id=$1 AND a.service_kind='application' AND a.traffic_enabled AND a.active_container_id IS NOT NULL AND NOT d.worker_mode").bind(id).fetch_optional(&state.pool).await?;
        let Some((container, port)) = row else {
            if let Some(label) = state.gateway.automatic_label(&host) {
                let pending: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM applications WHERE id=$1
                     AND (automatic_domain_label=$2 OR $3) AND service_kind='application'
                     AND traffic_enabled AND NOT worker_mode AND active_deployment_id IS NULL
                     AND active_container_id IS NULL)",
                )
                .bind(id)
                .bind(label)
                .bind(state.gateway.resource(&host).is_some())
                .fetch_one(&state.pool)
                .await?;
                if pending {
                    return Ok((StatusCode::NOT_FOUND, [
                        (header::CACHE_CONTROL,"no-store"),
                        (header::CONTENT_SECURITY_POLICY,"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"),
                    ], axum::response::Html(include_str!("undeployed.html"))).into_response());
                }
            }
            return Err(missing());
        };
        let info = crate::deployments::inspect_gateway_container(&state, id, &container).await?;
        if info.state.and_then(|s| s.running) != Some(true) {
            return Err(unavailable());
        }
        let gateway = state.gateway.snapshot();
        let network = gateway.network.as_ref().ok_or_else(unavailable)?;
        let ip = info
            .network_settings
            .and_then(|n| n.networks)
            .and_then(|mut n| n.remove(network))
            .and_then(|n| n.ip_address)
            .and_then(|ip| ip.parse::<IpAddr>().ok())
            .ok_or_else(unavailable)?;
        if ip.is_unspecified() || ip.is_loopback() || ip.is_multicast() {
            return Err(unavailable());
        }
        upstream = SocketAddr::new(ip, u16::try_from(port).map_err(|_| unavailable())?).to_string();
        "application"
    } else {
        return Err(missing());
    };
    let mut response = StatusCode::NO_CONTENT.into_response();
    response
        .headers_mut()
        .insert("x-ferrix-service-type", kind.parse().unwrap());
    response.headers_mut().insert(
        "x-ferrix-upstream",
        upstream.parse().map_err(|_| unavailable())?,
    );
    Ok(response)
}

pub(crate) async fn attach(
    state: &AppState,
    config: &mut ContainerCreateBody,
) -> Result<(), String> {
    let gateway = state.gateway.snapshot();
    let Some(name) = gateway.network.as_ref() else {
        return Ok(());
    };
    let network = tokio::time::timeout(
        Duration::from_secs(5),
        state.docker.inspect_network(name, None),
    )
    .await
    .map_err(|_| "Ingress network lookup timed out.")?
    .map_err(|_| "Start the Ferrix Caddy proxy to create its ingress network.")?;
    if network
        .labels
        .as_ref()
        .and_then(|l| l.get("io.ferrix.ingress"))
        != Some(name)
    {
        return Err("Ingress network ownership could not be verified.".into());
    }
    config
        .networking_config
        .as_mut()
        .ok_or("Missing networking configuration.")?
        .endpoints_config
        .get_or_insert_with(HashMap::new)
        .insert(name.clone(), EndpointSettings::default());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automatic_names_are_exact_and_resource_specific() {
        let c = GatewayConfig {
            suffix: Some("localhost".into()),
            port: 9080,
            local: true,
            https: false,
            network: None,
            private_ip: None,
        };
        let id = Uuid::new_v4();
        let host = c.hostname(Resource::Application(id)).unwrap();
        assert_eq!(c.resource(&host), Some(Resource::Application(id)));
        assert!(c.resource(&format!("{host}.evil.test")).is_none());
        assert!(
            c.resource(&format!("app-{}.localhost", id.hyphenated()))
                .is_none()
        );
        assert!(
            c.url(Resource::Application(id))
                .unwrap()
                .starts_with("http://app-")
        );
        assert!(
            c.url(Resource::Application(id))
                .unwrap()
                .ends_with(":9080/")
        );
        let secure = GatewayConfig {
            https: true,
            port: 443,
            ..c.clone()
        };
        assert_eq!(
            secure.url(Resource::Application(id)),
            Some(format!("https://{host}/"))
        );
        let remote = GatewayConfig {
            suffix: Some("203-0-113-10.sslip.io".into()),
            local: false,
            ..c
        };
        assert!(
            remote
                .url(Resource::Application(id))
                .unwrap()
                .starts_with("https://app-")
        );
    }
}

#[cfg(test)]
mod live_settings_tests {
    use super::*;
    #[test]
    fn hot_configuration_changes_preserve_revision_order_and_exclude_unrelated_hosts() {
        let mut settings = GatewaySettings {
            mode: "tunnel".into(),
            public_ip: String::new(),
            ingress_ip: "127.0.0.1".into(),
            domain_suffix: "apps.example.com".into(),
            network: "ferrix_ingress".into(),
            https: true,
            http_port: 80,
            https_port: 443,
        };
        let gateway = Gateway::new(GatewayConfig::default());
        let resource = Resource::Application(Uuid::new_v4());
        gateway.apply(2, settings.build().unwrap());
        assert!(gateway.url(resource).unwrap().starts_with("https://app-"));
        assert!(gateway.resource("dashboard.apps.example.com").is_none());
        gateway.apply(1, GatewayConfig::default());
        assert!(gateway.url(resource).is_some());
        settings.domain_suffix = "other.example.com".into();
        gateway.apply(3, settings.build().unwrap());
        assert!(gateway.url(resource).unwrap().contains("other.example.com"));
        gateway.apply(4, GatewayConfig::default());
        assert!(gateway.url(resource).is_none());
    }
    #[test]
    fn rejects_unsafe_domain_settings() {
        let mut config = GatewaySettings {
            mode: "sslip.io".into(),
            public_ip: "127.0.0.1".into(),
            ingress_ip: "127.0.0.1".into(),
            domain_suffix: "example.com".into(),
            network: "ferrix_ingress".into(),
            https: true,
            http_port: 80,
            https_port: 443,
        };
        assert!(config.build().is_err());
        config.public_ip = "8.8.8.8".into();
        assert!(config.build().is_ok());
        config.mode = "tunnel".into();
        for suffix in [
            "*.example.com",
            "https://example.com",
            "bad\n.example.com",
            "localhost",
            "-bad.example.com",
        ] {
            config.domain_suffix = suffix.into();
            assert!(config.build().is_err());
        }
        config.domain_suffix = "example.com".into();
        config.network = "other/network".into();
        assert!(config.build().is_err());
    }
}

#[cfg(test)]
#[tokio::test]
#[ignore = "requires FERRIX_TEST_DATABASE_URL"]
async fn pending_automatic_domain_returns_html_only_for_known_services() {
    let f = crate::deployments::test_support::Fixture::new().await;
    let mut state = f.state.clone();
    state.gateway = GatewayConfig::private_fixture().into();
    let label: String =
        sqlx::query_scalar("SELECT automatic_domain_label FROM applications WHERE id=$1")
            .bind(f.service)
            .fetch_one(&state.pool)
            .await
            .unwrap();
    for (host, pending) in [
        (format!("{label}.home.arpa"), true),
        (format!("app-{}.home.arpa", f.service.simple()), true),
        ("unknown.home.arpa".to_string(), false),
    ] {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, host.parse().unwrap());
        let response = route(State(state.clone()), headers)
            .await
            .unwrap_or_else(IntoResponse::into_response);
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE]
                .to_str()
                .unwrap()
                .starts_with("text/html"),
            pending
        );
        if pending {
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
            let body = axum::body::to_bytes(response.into_body(), 4096)
                .await
                .unwrap();
            assert!(
                std::str::from_utf8(&body)
                    .unwrap()
                    .contains("This service is not deployed yet.")
            );
        }
    }
    f.finish().await;
}
