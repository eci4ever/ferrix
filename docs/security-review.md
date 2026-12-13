# Ferrix security review

This review covers the control plane based on v0.2.28, its build inputs and its local test environment. It does not certify a running customer installation.

## Control checks

| Area | Evidence and expected behavior |
| --- | --- |
| Sessions and origin checks | The HTTP integration suite covers anonymous requests, authentication, session changes and tenant isolation. The production test checks secure and HttpOnly cookies, rejected cross-origin setup and login after restart. |
| Roles, projects and API keys | The resource permission and API key suites cover scoped access, assignment changes and key lifecycle. Host Docker inventory requires platform administrator access. |
| Private data | The API applies no-store, no-referrer and nosniff outside the session guard, including early rejections. HTTP tests assert these headers on success and error responses. Existing state tests cover scoped client caching. HTTP cache directives do not clear application memory. |
| Browser | The control plane disallows framing, plugins and base URL overrides. Production scripts must come from the same origin. HTML uses no-store while versioned assets remain cacheable. Vite permits its development scripts. Hosted applications use a separate gateway and control their own policy. |
| Build and release | The Docker context test checks positive and negative file fixtures. Recovery files, signing material, nested Git metadata and credential files stay out of the production build context. Release CI separately checks the image and promotes the verified digest. |
| Operations | Local tests exercise scheduled commands, backups, project recovery, domains and notification access. Production Compose runs the API with a read-only root filesystem and no-new-privileges. Docker socket access remains highly privileged. Limit host and platform administrator access accordingly. |

## Dependency review

Run `npm audit` from `apps/web` and `cargo audit` from the root. Compare any lockfile reports with `cargo tree --locked` and `cargo tree --locked --target x86_64-unknown-linux-gnu` for the release target. Repeat when changing features or targets.

The December 2026 review updated lettre, serde_json and url, plus withdrawn releases of serde and pin-project-lite. RustSec still reports rsa and libsqlite3-sys in the lockfile. SQLx resolves optional MySQL and SQLite packages in the lockfile, but neither reported dependency appears in the enabled macOS ARM64 or Linux AMD64 tree. Reassess before enabling additional drivers. Track the maintenance warnings for chrono and chrono-tz separately. No advisories were suppressed.

## Limits

The controls above do not cover every code path or external service. Live cloud storage, external identity providers, paid AI services and production infrastructure require separate authorized validation. Keep recovery bundles and signing keys outside the checkout even when ignore rules apply. Never store secrets in web assets.
