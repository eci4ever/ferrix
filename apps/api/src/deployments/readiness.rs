//! Bounded activation checks. Network destinations come only from Docker-owned loopback bindings.
use super::*;
use bollard::models::{ContainerCreateBody, HealthConfig};
use std::time::Duration;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Readiness {
    pub mode: String,
    pub path: String,
    pub command: Vec<String>,
    pub timeout_seconds: u64,
}
impl Default for Readiness {
    fn default() -> Self {
        Self {
            mode: "image".into(),
            path: "/".into(),
            command: vec![],
            timeout_seconds: 120,
        }
    }
}
impl Readiness {
    pub fn validate(&self, worker: bool) -> Result<(), ApiError> {
        if !matches!(self.mode.as_str(), "image" | "http" | "tcp" | "command")
            || !(5..=300).contains(&self.timeout_seconds)
        {
            return Err(invalid(
                "Choose image, HTTP, TCP or command readiness and a timeout from 5 to 300 seconds.",
            ));
        }
        if worker && matches!(self.mode.as_str(), "http" | "tcp") {
            return Err(invalid(
                "Workers must use image or command readiness checks.",
            ));
        }
        if self.path.len() > 1024
            || !self.path.starts_with('/')
            || self.path.starts_with("//")
            || self.path.chars().any(|c| c.is_control() || c == '\\')
        {
            return Err(invalid(
                "HTTP readiness path must be a relative path starting with a single slash, without control characters.",
            ));
        }
        if self.command.len() > 64
            || self.command.iter().map(String::len).sum::<usize>() > 4096
            || self.command.iter().any(|arg| arg.contains('\0'))
            || (self.mode == "command" && self.command.first().is_none_or(|arg| arg.is_empty()))
        {
            return Err(invalid(
                "Health command must be a non-empty JSON argument array, at most 64 arguments and 4 KiB, without null bytes.",
            ));
        }
        Ok(())
    }
    pub fn apply(&self, config: &mut ContainerCreateBody) {
        match self.mode.as_str() {
            "image" => {}
            "command" => {
                let mut command = vec!["CMD".into()];
                command.extend(self.command.clone());
                config.healthcheck = Some(HealthConfig {
                    test: Some(command),
                    interval: Some(1_000_000_000),
                    timeout: Some(3_000_000_000),
                    retries: Some(3),
                    ..Default::default()
                });
            }
            _ => {
                config.healthcheck = Some(HealthConfig {
                    test: Some(vec!["NONE".into()]),
                    ..Default::default()
                })
            }
        }
    }
}

pub(super) async fn wait(
    state: &AppState,
    app: Uuid,
    container: &str,
    port_key: &str,
    settings: &Readiness,
    network: bool,
) -> Result<Option<i32>, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|_| "Could not initialize readiness checks.")?;
    let check = async {
        let mut ready = 0;
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let info = worker::inspect_owned(state, app, container)
                .await
                .map_err(|_| "Could not verify candidate ownership and state.")?;
            let status = info
                .state
                .ok_or("Docker did not return a candidate state.")?;
            if status.running != Some(true)
                || status.restarting == Some(true)
                || info.restart_count.unwrap_or(0) > 0
            {
                return Err("Candidate exited or restarted before readiness. The previous deployment will be preserved/restored.".into());
            }
            let port = if network {
                Some(
                    info.network_settings
                        .and_then(|n| n.ports)
                        .and_then(|mut p| p.remove(port_key))
                        .flatten()
                        .and_then(|p| {
                            p.into_iter()
                                .find(|b| b.host_ip.as_deref() == Some("127.0.0.1"))
                        })
                        .and_then(|b| b.host_port)
                        .and_then(|p| p.parse::<u16>().ok())
                        .filter(|p| *p > 0)
                        .ok_or("Docker did not allocate the candidate loopback port.")?,
                )
            } else {
                None
            };
            let healthy = match settings.mode.as_str() {
                "http" => {
                    let url = format!(
                        "http://127.0.0.1:{}{}",
                        port.ok_or("HTTP check requires a web application.")?,
                        settings.path
                    );
                    client
                        .get(url)
                        .send()
                        .await
                        .is_ok_and(|response| response.status().is_success())
                }
                "tcp" => tokio::time::timeout(
                    Duration::from_secs(3),
                    tokio::net::TcpStream::connect((
                        std::net::Ipv4Addr::LOCALHOST,
                        port.ok_or("TCP check requires a web application.")?,
                    )),
                )
                .await
                .is_ok_and(|r| r.is_ok()),
                "command" => status
                    .health
                    .and_then(|h| h.status)
                    .is_some_and(|h| h.to_string() == "healthy"),
                _ => status
                    .health
                    .and_then(|h| h.status)
                    .is_none_or(|h| h.to_string() == "healthy"),
            };
            ready = if healthy { ready + 1 } else { 0 };
            if ready >= 2 {
                return Ok(port.map(i32::from));
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(settings.timeout_seconds),check).await
        .map_err(|_|format!("Readiness timed out after {} seconds. The previous deployment will be preserved/restored. Review runtime logs and health check settings.",settings.timeout_seconds))?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_probe_destinations_and_commands() {
        for path in [
            "https://example.com",
            "//example.com",
            "/\\evil",
            "/\r\nHost: evil",
        ] {
            assert!(
                Readiness {
                    path: path.into(),
                    ..Default::default()
                }
                .validate(false)
                .is_err()
            );
        }
        for timeout_seconds in [0, 4, 301] {
            assert!(
                Readiness {
                    timeout_seconds,
                    ..Default::default()
                }
                .validate(false)
                .is_err()
            );
        }
        assert!(
            Readiness {
                mode: "http".into(),
                ..Default::default()
            }
            .validate(true)
            .is_err()
        );
        assert!(
            Readiness {
                mode: "command".into(),
                ..Default::default()
            }
            .validate(false)
            .is_err()
        );
        let settings = Readiness {
            mode: "command".into(),
            command: vec!["test".into(), "-f".into(), "/tmp/ready".into()],
            ..Default::default()
        };
        settings.validate(true).unwrap();
        let mut config = ContainerCreateBody::default();
        settings.apply(&mut config);
        assert_eq!(
            config.healthcheck.unwrap().test.unwrap(),
            vec!["CMD", "test", "-f", "/tmp/ready"]
        );
        let old: Readiness = serde_json::from_value(json!({})).unwrap();
        assert_eq!(old.timeout_seconds, 120);
    }
}
