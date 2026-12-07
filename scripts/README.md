# Repository scripts

Rust and TypeScript are Ferrix's primary application languages. Python and Shell
support development, release verification and operations; they are not additional
application servers. Keep scripts with distinct responsibilities rather than
rewriting working checks only to change GitHub's language chart.

## Development setup

| Script | Purpose |
| --- | --- |
| `setup-dev.py` | Create the current user's initial development profile; also configures local domains |
| `setup-domains.py` | Add domain settings to an existing development profile |
| `setup-auth-env.py` | Add missing auth settings to an existing profile without replacing secrets |

The latter two are still documented upgrade paths for existing clones. Their
additive behavior differs from initial setup, which refuses to overwrite `.env`.
See [local development](../docs/development.md) and [authentication](../docs/auth.md).

## Installation and agent access

- `install.sh` and `update.sh` are the public VPS installation/update entrypoints.
  Their compatibility and recovery checks are covered by `tests/install.sh`,
  `tests/update-command.sh` and `tests/test_self_update.py`.
- `agents/deploy-image.py` is a documented API-key deployment client.
  `agents/test_deploy_image.py` checks its credential transport.

## Release helpers

| Helper | Purpose |
| --- | --- |
| `ci/release_version.py` | Validate release tags against the source version |
| `ci/check_image_scan.py` | Validate scan reports and enforce the vulnerability gate |
| `ci/promote-image.sh` | Promote an already verified image without rebuilding it |
| `tests/build-context.py` | Verify required/excluded Docker build inputs |
| `tests/production.py` | Exercise an isolated production stack |

Run CI helper tests without Docker or application services:

```sh
python3 -m unittest discover -s scripts/ci -p 'test_*.py' -v
```

The old changed-file selector and its tests were removed after CI switched to
full checks for releases and manual runs. No active workflow calls that selector.
See [the current CI policy](../docs/development.md#checks).

## Integration and browser checks

These scripts cover different boundaries. They are not interchangeable just
because several use disposable schemas or Docker fixtures.

| Runner | Coverage |
| --- | --- |
| `tests/private-registry.py` | Authenticated TLS registry pull with disposable credentials and scoped cleanup |
| `tests/services-ui.py` | Browser suite in `apps/web/e2e` against an isolated API/frontend |
| `tests/automatic-domains.py` | Real Caddy routing and automatic-domain behavior |
| `tests/resource-permissions-live.py` | Resource access and terminal permissions; shared fixture for other live checks |
| `tests/project-services-deployment-live.py` | Project/environment lifecycle, service controls and deployments |
| `tests/security-actions-live.py` | Session revocation, password changes and MFA boundaries |
| `tests/backup-s3.py` | Disposable S3 fixture and backup integration runners |
| `tests/database-backup-restore-live.py` | PostgreSQL/MariaDB backup and independent restore |
| `tests/shared-mariadb-live.py` | Shared MariaDB user/database isolation |
| `tests/logical-backup-schedules-live.py` | Scheduled logical backups and restore |
| `tests/s3-failure-recovery-live.py` | S3 outage, interrupted transfers and recovery |
| `tests/php-template-live.py` | PHP template deployment and student isolation |
| `tests/php-lan-live.py` | PHP application over private LAN ingress and TLS |
| `tests/database-images.py` | Patched-image initialization, restart and restore |
| `tests/application-images.py` | Patched Nginx HTTP/JavaScript, restart and graceful stop |

`tests/php-template-browser.mjs` and `tests/shared-mariadb-browser.mjs` are browser
helpers invoked by their live runners. `tests/s3-transfer-proxy.py` supplies fault
injection for S3 recovery checks. Keep those helpers with their callers.

`tests/test_application_archive.py` and `tests/test_self_update.py` are offline
regression suites selected by CI. Live runners require their documented local
prerequisites and can build images or start containers; do not run all files by
glob against a production environment. Use only your clone's development profile.

## Source classification

[`.gitattributes`](../.gitattributes) marks the vendored picomatch runtime and
third-party database logos as vendored, and dependency lockfiles as generated.
Keep license/provenance notices and lockfiles in Git. Owned tests, Shell scripts,
SQL migrations, PHP starter templates and editable UI components remain regular
source. GitHub's language statistics will therefore still include supporting
languages where they represent first-party code.

When removing a script, check workflow commands, test discovery, imports,
subprocess callers and documentation. A manual integration runner with no CI
entry is not automatically obsolete.
