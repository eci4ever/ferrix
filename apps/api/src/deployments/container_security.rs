use super::*;
use bollard::models::ContainerCreateBody;
use std::collections::HashMap;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub(super) struct Security {
    pub stop_grace_seconds: i64,
    pub non_root_user: Option<String>,
    pub read_only_rootfs: bool,
}
impl Default for Security {
    fn default() -> Self {
        Self {
            stop_grace_seconds: 10,
            non_root_user: None,
            read_only_rootfs: false,
        }
    }
}
impl Security {
    pub fn validate(&self) -> Result<(), ApiError> {
        if !(1..=60).contains(&self.stop_grace_seconds) {
            return Err(invalid(
                "Stop grace period must be between 1 and 60 seconds.",
            ));
        }
        if let Some(user) = &self.non_root_user {
            let parts: Vec<_> = user.split(':').collect();
            if user.len() > 32
                || parts.len() > 2
                || parts.iter().any(|part| {
                    part.is_empty()
                        || !part.bytes().all(|b| b.is_ascii_digit())
                        || part
                            .parse::<u32>()
                            .ok()
                            .is_none_or(|id| id == 0 || id == u32::MAX)
                })
            {
                return Err(invalid(
                    "Use a non-root numeric UID or UID:GID, for example 10001:10001. Zero is not allowed.",
                ));
            }
        }
        Ok(())
    }
    pub fn apply(&self, config: &mut ContainerCreateBody) {
        config.stop_timeout = Some(self.stop_grace_seconds);
        if let Some(user) = &self.non_root_user {
            config.user = Some(user.clone());
        }
        if let Some(host) = config.host_config.as_mut() {
            host.init = Some(true);
            host.readonly_rootfs = Some(self.read_only_rootfs);
            if self.read_only_rootfs {
                host.tmpfs.get_or_insert_with(HashMap::new).insert(
                    "/tmp".into(),
                    "rw,nosuid,nodev,noexec,size=67108864,mode=1777".into(),
                );
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_numeric_non_root_and_stop_bounds() {
        for user in [
            "0",
            "00:1",
            "1000:0",
            "root",
            "-1",
            "1:2:3",
            "",
            "4294967295",
        ] {
            assert!(
                Security {
                    non_root_user: Some(user.into()),
                    ..Default::default()
                }
                .validate()
                .is_err()
            );
        }
        for user in ["1000", "10001:10001", "65534:65534"] {
            assert!(
                Security {
                    non_root_user: Some(user.into()),
                    ..Default::default()
                }
                .validate()
                .is_ok()
            );
        }
        for seconds in [0, 61] {
            assert!(
                Security {
                    stop_grace_seconds: seconds,
                    ..Default::default()
                }
                .validate()
                .is_err()
            );
        }
    }
    #[test]
    fn applies_to_docker_and_legacy_snapshots_keep_defaults() {
        let legacy: Security = serde_json::from_value(json!({})).unwrap();
        assert_eq!(legacy.stop_grace_seconds, 10);
        let mut config = ContainerCreateBody {
            host_config: Some(Default::default()),
            ..Default::default()
        };
        Security {
            stop_grace_seconds: 45,
            non_root_user: Some("1000:1000".into()),
            read_only_rootfs: true,
        }
        .apply(&mut config);
        assert_eq!(config.stop_timeout, Some(45));
        assert_eq!(config.user.as_deref(), Some("1000:1000"));
        let host = config.host_config.unwrap();
        assert_eq!(host.readonly_rootfs, Some(true));
        assert!(host.tmpfs.unwrap().contains_key("/tmp"));
    }
}
