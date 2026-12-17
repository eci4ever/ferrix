# Docker image deployments

The first deployment flow follows Dokploy's resource hierarchy: organization → project → environment → service. Each new project receives `production`; the new migration also backfills existing projects. Managers can add environments such as `staging`, create applications, edit configuration and deploy. Members can view applications/history/logs but cannot read saved environment values or mutate deployments. All resource access is scoped to the active organization.

## Use

1. Open **Projects**, then select a project.
2. Select `production` or create another environment.
3. Select **Create Service** → **Application** or **Database**. The new Application form starts with a digest-pinned patched Ferrix Nginx image on container port `80`; replace it with your own image when needed. Existing applications keep their saved image. See the [starter-image guide](../deploy/application-images/README.md). Database opens a selector for PostgreSQL 17, MongoDB 8, MariaDB 11.4 or Redis 8.
4. Open the service, save its configuration and select **Deploy**.
5. Follow queued → running → succeeded/failed in deployment history. Open the runtime address when running.

Configuration changes are saved separately and take effect only on the next deployment. Deployments snapshot their configuration when queued, so editing settings cannot change an already queued deployment. Redeploy pulls the tag again and pins the new container to the resulting immutable image ID.

## Database

Database services use persistent named volumes, generated credentials and a private environment network. No database port is published on the host. Applications deployed in the same environment can connect using the connection URL shown to managers. Credentials become locked once a deployment is queued, so changing a password in configuration cannot silently diverge from the initialized database. Database redeployment briefly stops the old container before starting its replacement; failed candidates are removed before restarting the previous container. Back up service database volumes separately from Ferrix's metadata database.



## Runtime behavior

A Tokio worker in the API process polls the PostgreSQL queue. HTTP handlers only persist jobs and return 202; they do not perform long Docker operations. A partial unique index permits at most one queued/running job per application. A schema-specific PostgreSQL session advisory lock serializes workers across API processes. A worker recovers interrupted running jobs as failed, preserving the application's last activated container. Queued jobs survive restart. Each deployment has a five-minute deadline.

The worker rechecks the requesting user's membership before starting a queued deployment. It pulls the image, creates a candidate, starts it, and checks that it remains running on successive inspections. Images with a healthcheck must become healthy. A running state without a healthcheck is not an HTTP readiness guarantee. Activation and success are committed together. For stateless applications, on failure the previous activated container stays active; before the first success there is no active container. Database behavior is described above.

Candidate/replaced containers are cleaned only when their Ferrix application/deployment labels match terminal records in this database and they are not the current active container. Other users' containers and development Compose resources are preserved. Anonymous volumes are never deleted by the worker. Labels include application, deployment, environment, project and organization UUIDs; container names include application and deployment IDs to avoid collisions across users.

Each application container has 512 MiB memory, one CPU and 256 PIDs, no host mounts or privileged-mode configuration, `no-new-privileges`, an unless-stopped restart policy, and rotating Docker logs. An automatic loopback port is allocated by Docker, preventing fixed-port collisions between users. Its address belongs to the Docker host. On a local installation open `http://127.0.0.1:<port>`; use the automatic domain shown on the Application page for a stable URL through Caddy, locally or on a VPS (see production.md). Existing Applications need one redeploy after enabling automatic domains. The loopback diagnostic port changes on redeploy. Deployments still have a brief handover and do not guarantee zero downtime.

The Application service supports public and [private Docker images](container-registries.md) and GitHub Dockerfile builds, one container per application on the connected Docker server. It supports a service-owned persistent named volume, command arguments and background workers; see [Application storage](application-storage.md). It does not implement Application Swarm services or replicas. Unconfigured image-declared volumes are rejected to prevent anonymous data loss. Application containers use the Docker server's native image architecture; the Ferrix release image remains amd64 only.

Environment values are encrypted at rest using the existing auth key with an application-specific authenticated context, including immutable deployment snapshots. Keep the auth key in backups. Values are passed directly to Docker without shell interpolation. Saved values are returned only to organization managers. Container output is read-only, bounded to the latest 100 lines/64 KiB, and can contain anything the application prints; avoid printing secrets. Deployment progress uses bounded phase messages and does not store environment values. Read polling authenticates without extending inactivity expiry.

## API

All paths are under `/api/v1`; authenticated unsafe requests also require the configured exact Origin.

| Method | Path | Purpose |
| --- | --- | --- |
| GET / POST | `/projects/{id}/environments` | List/create project environments |
| GET / POST | `/environments/{id}/services` | List/create all service types |
| GET | `/services/{id}` | Read service metadata |
| GET / POST | `/services/{id}/configuration` | Manager-only configuration |
| POST | `/services/{id}/deploy` | Queue immutable deployment snapshot |
| GET | `/services/{id}/runtime`, `/deployments`, `/logs` | Service runtime, history and output |
| GET / POST | `/environments/{id}/applications` | List/create applications |
| GET | `/applications/{id}` | Read application metadata |
| GET / POST | `/applications/{id}/configuration` | Manager-only configuration, including environment values |
| POST | `/applications/{id}/deploy` | Snapshot configuration and queue deployment; 409 if already pending |
| GET | `/applications/{id}/deployments` | Latest 30 deployment records/progress |
| GET | `/applications/{id}/runtime` | Live Docker state and loopback port |
| GET | `/applications/{id}/logs` | Bounded current-container output |

## Tests

Run Rust formatting, Clippy and all PostgreSQL/Docker integration tests against your own development database. `deployment.rs` creates a unique schema and labeled disposable containers, covers tenant isolation and permissions, encryption, immutable queued configuration, worker concurrency, successful Nginx HTTP responses, failure preservation, interrupted-job recovery and redeployment cleanup, and cleans its own resources. It needs Docker and curl.

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
FERRIX_TEST_DATABASE_URL=<your-development-database-url> cargo test --workspace -- --include-ignored
cd apps/web
npm run build
```

For browser checks, start the API on port 8088 using a fresh temporary PostgreSQL schema and `FERRIX_AUTH_ORIGIN=http://127.0.0.1:5180`; start Vite with `FERRIX_BIND=127.0.0.1:8088 FERRIX_WEB_PORT=5180`. Install Chromium with `npx playwright install chromium`, then:

```sh
FERRIX_E2E_URL=http://127.0.0.1:5180 FERRIX_E2E_DISPOSABLE=1 npm run test:e2e
```

Never point browser registration tests at a user database. The test verifies fresh setup before creating a disposable account/project, tests environment selection, configuration, deploy, HTTP access and mobile overflow, and writes desktop/mobile screenshots under `/private/tmp`. Stop the preview API before removing its labeled test containers and dropping only its temporary schema. Preserve the main development services and data.

The repeatable browser runner allocates preview ports and a disposable schema in the current user's database, then removes only its own test resources:

```sh
python3 scripts/tests/services-ui.py
```

It covers creation, configuration and real Docker deployment of Application and PostgreSQL, plus desktop/mobile layouts. The Docker integration test additionally verifies PostgreSQL data survives redeployment.

## Delete a service

Use the trash button on a project service card, type the exact service name and confirm. Deletion removes its containers, service configuration and deployment history. Database volumes are retained by default for manual recovery; choose **Permanently delete data** to remove only that service’s labeled volumes. Retained volumes are not automatically reused by newly created services. Shared environment networks, images and other services remain intact. Organization managers can delete Application/Database. Pending deployments block deletion. Docker cleanup failures retain the record for retry, although some containers may already have been removed.

The authenticated `DELETE /api/v1/services/{id}` accepts `{ "name": "exact service name", "remove_data": false }` and returns 204 on success.

## Service controls and live status

Project cards poll one environment-scoped Docker inventory every five seconds. A green LED means all tracked containers are running, amber means starting/restarting/partially running, red means unhealthy or missing, and gray means stopped, undeployed or unavailable. The text label also communicates status. These are container/healthcheck states, not HTTP availability checks. Failed polling clears the previous green indication; opening a detail page polls runtime every three seconds without renewing session inactivity expiry.

All service types share **General**, **Environment** and **Logs** tabs. **Deploy** applies saved configuration and pulls the image. **Reload** restarts the existing deployed containers with no image pull or configuration changes. **Stop** requires confirmation and retains data; **Start** resumes those containers. Deploy is required to recreate containers.

Runtime operations require organization manager access. The service row lock serializes operations with deploy and deletion, and queued/running deployments block lifecycle controls. Only verified owned containers are affected.

The Environment tab loads manager-only encrypted values on demand. Save changes and then Deploy to apply them; Reload keeps deployed values. PostgreSQL reserves `POSTGRES_*` and `PG*`; MongoDB reserves `MONGO*`; MariaDB reserves `MARIADB_*`/`MYSQL_*`; Redis reserves `REDIS*` for managed credentials and initialization behavior. Other variables such as `TZ` are supported. Database credentials remain locked after the first deployment. Internal credentials have masked passwords, show/hide and copy controls; Only MariaDB has a separate root-password field.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1/environments/{id}/service-status` | Scoped batch runtime states; all organization members |
| POST | `/api/v1/services/{id}/control` | `{ "operation": "start" }` (also `stop` or `reload`); manager only |
| GET / POST | `/api/v1/services/{id}/environment` | Read/save `{ "environment": "KEY=value" }`; manager only |

Terminal, per-service monitoring and database backup/restore remain outside this step.

## Database engines

The Database dialog offers exactly PostgreSQL, MongoDB, MariaDB and Redis. MySQL and libSQL are not available. `POST /environments/{id}/services` accepts `kind: "database"` and `engine: "postgres" | "mongodb" | "mariadb" | "redis"`. Omitted engine defaults to PostgreSQL for compatibility. Engine is immutable, including before the first deploy; create a separate service to change engines. Existing encrypted PostgreSQL configurations deserialize as PostgreSQL without a migration. Service metadata exposes the engine without credentials.

| Engine | Default registry package (digest-pinned) | Internal port | Persistent storage |
| --- | --- | --- | --- |
| PostgreSQL | `ghcr.io/eci4ever/ferrix-database-postgres` | 5432 | `/var/lib/postgresql/data` |
| MongoDB | `ghcr.io/eci4ever/ferrix-database-mongodb` | 27017 | `/data/db` and `/data/configdb` |
| MariaDB | `ghcr.io/eci4ever/ferrix-database-mariadb` | 3306 | `/var/lib/mysql` |
| Redis | `ghcr.io/eci4ever/ferrix-database-redis` | 6379 | `/data`, AOF enabled |

New services save the patched registry image by immutable digest. Existing services keep their original selection on save/redeploy; running databases are not updated. Every deployment still requires a passing scan. See [patched database images](../deploy/database-images/README.md).

All engines require authentication and remain private to the environment network. MongoDB initializes an administrative user in `admin`; its connection URL includes `authSource=admin` and the selected database is created on first write. MariaDB generates independent application and root passwords; its connection URL uses the compatible `mysql://` protocol. Redis uses the default authenticated user and database 0, a dataset limit of 75% of container memory rounded down to whole MiB (384 MiB by default) with no eviction, and AOF persistence (not a backup or a guarantee against all crash data loss).

Organization owners and admins set CPU and memory at creation or in Configuration. Database services default to 1 CPU core and 512 MiB, except MongoDB which defaults to 1024 MiB and uses a 256 MiB WiredTiger cache. Choose enough memory for the engine and workload. Save and deploy to replace the container during a maintenance window. Reload does not apply new limits. Before replacing a manually resized container, save its intended limits in Ferrix.

The service creation and configuration APIs accept `cpus` (0.01 to 1024 in steps of 0.01) and `memory_mib` (6 to 1048576, whole MiB). Omitted fields preserve saved values on edit. GET configuration includes `active_limits` from the active deployment snapshot, or null before activation. This snapshot does not track manual Docker overrides. Project, organization and host quotas reserve the maximum of saved, active and queued limits per resource.

Healthchecks use each engine's native authenticated probe, except PostgreSQL's readiness probe. Database replacement stops the previous writer before starting its successor; persistent volumes survive Stop, Reload and redeploy. Credential/root-password changes lock after the first deployment is queued.

Integration tests authenticate, write data, reject anonymous reads, replace containers, read the original data and delete only owned volumes for all four engines.

Earlier Ferrix binaries only understand PostgreSQL service configuration; do not use an older worker to deploy newly created non-PostgreSQL database services.

## Static websites through Application

Bundle website files into an Nginx or Caddy Docker image, publish the image to a
public registry, then create an **Application** using that image and container
port 80. Its automatic domain supports JavaScript, assets and HTTPS just like
any other Application. Configure SPA fallback in the image's web server when
client-side routes need it. There is no separate Static Website upload service.

```dockerfile
FROM ghcr.io/eci4ever/ferrix-application-nginx@sha256:8f2b587962186bac2f0d2b50e064cec503e2879d96747b2e44b2ec94093c855e
COPY dist/ /usr/share/nginx/html/
```

Application and Database are the only accepted service types. Historical
migrations remain unchanged; migration 0010 removes retired Compose service
records, Static Website releases/files and old Hosting accounts/metadata.

## Application rollback

Organization managers can select Rollback on a successful Application deployment in Deployment History. Confirmation queues a new deployment with the source snapshot’s port and encrypted environment, and its immutable Docker image ID. Saved service settings remain available for a subsequent regular deploy. Pending deployments block another deployment or rollback.

`POST /api/v1/services/{id}/rollback` accepts `{ "deployment_id": "uuid" }` and returns HTTP 202 with the queued deployment ID. API keys require the deploy scope. Database services and unsuccessful or foreign source deployments are rejected. History exposes `rollback_of` for rollback jobs.

The original image must remain on the connected Docker server. If it has been removed, rollback fails without pulling a mutable tag. The current Application stays active on failure. Rollback does not restore database or external data, and old environment secrets may no longer be valid.

## Custom domains and HTTPS

Application services have a Domains tab for up to ten custom hostnames. Organization managers can add, check and remove domains. Members can view their organization's domain records. Removing a service cascades its domain records, and removing a domain stops routing even while Caddy retains its cached certificate.

On a VPS, point the hostname's A record to `FERRIX_PUBLIC_IP` and add the displayed `_ferrix-challenge.<hostname>` TXT value to prove ownership. Use DNS-only mode during verification and remove conflicting AAAA records. The check requires all resolved addresses to match the configured server. Hostnames become routable after successful DNS proof. A verified hostname can belong to only one Application. Dashboard and generated automatic hostnames are reserved.

Locally, use a name such as `myapp.localhost`. Local domain checks activate it without public DNS records and use the existing local Caddy CA. Trust that root in the operating system to verify HTTPS. Local profiles with HTTPS disabled continue using HTTP.

Caddy's existing on-demand TLS authorization checks verified domains in PostgreSQL without DNS or outbound calls. Public HTTPS issuance requires reachable ports 80/443 and the hostname pointing directly to the VPS. The Domains check establishes a trusted HTTPS connection to the configured ingress IP, using the hostname for SNI, and reports certificate expiry. It never follows redirects or probes DNS-supplied addresses. Checks are explicit, limited to once per minute per domain, with a last-checked timestamp. Caddy handles renewals independently. An unavailable check can reflect DNS propagation, firewall, CA issuance restrictions, untrusted local roots or a server unable to reach its own public address. A successful certificate check does not imply application health.

API routes are `GET/POST /api/v1/services/{id}/domains`, `POST /api/v1/services/{id}/domains/{domain_id}/check` and `DELETE /api/v1/services/{id}/domains/{domain_id}`. API keys require read, manage and delete scopes respectively. Database services reject domain management. Public CA issuance requires a real controlled domain/VPS; the automated Caddy test uses an isolated local CA.

## PostgreSQL and MariaDB backups

The Backups tab queues manual backups and restores into a **new Database service in the same environment**. Enter a unique service name in the restore dialog. Follow queued/running/succeeded/failed status before connecting an application. Failed restores can leave an empty or partially restored new service for inspection or deletion. The source database remains available. New service credentials are generated afresh; its database name and username match the snapshot.

Backups cover the configured database, including tables and schema. PostgreSQL uses a custom-format dump and a single-transaction restore without original owners/ACLs. MariaDB includes routines, events and triggers with a single-transaction dump; avoid concurrent DDL and use transactional tables for consistency. Server-wide users/roles, other databases and external files are outside these backups.

Dumps are streamed directly by a short-lived, resource-limited helper using the deployed database's immutable image ID and environment network. Dumps have restrictive file permissions in a dedicated named volume `ferrix-backups-<service UUID>`. They remain on the Docker host and are not encrypted by Ferrix. Keep Docker storage protected, preserve Ferrix metadata/auth key, monitor disk space and maintain an independent off-server backup for host/disk failure. Saved backup policies can enable S3 copies and retention; unconfigured services retain their existing local backups. Service deletion with permanent data removal also removes its backup volume; keeping data retains the volume but removes service/history records.

Backup files are atomically finalized and checksummed. The next backup clears stale partial dump files left by interrupted work. Restore verifies SHA-256 before importing and uses the same database version. The original image must remain available; local-only restores also require the original backup volume. S3 restores download and verify the original remote copy and can recreate missing local backup storage. Imported routines/functions can execute database code and should come from trusted sources. Backup contents and credentials are excluded from job messages and API responses.

Jobs persist in PostgreSQL and share the existing serialized deployment worker. The API returns HTTP 202 immediately. Runtime controls, deployment and deletion of affected services are blocked while operations are queued/running. The worker rechecks membership and ban status, verifies Docker ownership, enforces a twenty-minute operation deadline and stops helper containers before releasing the service. Interrupted work is marked failed after helper cleanup; an interrupted restore requires reviewing the new service, as completion may be unconfirmed.

Endpoints are `GET/POST /api/v1/services/{id}/backups` and `POST /api/v1/services/{id}/backups/{backup_id}/restore` with `{ "name": "Restored database" }`. Restore returns the operation and new Application IDs. API keys need read for history, deploy for backup, and both manage/deploy for restore. Organization members can view status; owners/admins can queue work. History includes the latest 100 source/target operations. MongoDB and Redis backups are outside this feature.

## Service logs and resource monitoring

Every Application and Database service has Logs and Monitoring tabs available to organization members. Log search filters the currently displayed buffer without sending the query to the server. Choose 100/500/1000 lines, refresh manually or enable Live tail for two-second snapshots. Pause stops live reads; auto-scroll is optional and search keeps the viewport stable. The viewer replaces its buffer when the active container changes and renders output as plain text. Hidden pages stop polling; switching tabs closes the active viewer. Lost access clears displayed telemetry.

`GET /api/v1/services/{id}/logs` and the legacy Application alias accept `tail` from 1–1000 and `timestamps=true/false`. Defaults remain 100 lines without timestamps. The response retains `logs` and adds container ID, checked timestamp and truncation metadata. Only the newest 64 KiB of text is retained. High-volume logs can exceed the visible window between snapshots. Older rotated logs and historical full-text search are outside this buffer.

`GET /api/v1/services/{id}/metrics` reads only the verified active container, with CPU usage in vCPU, configured CPU limit, RAM usage/limit and percentages of those limits. CPU uses Docker counter deltas; one vCPU is one CPU core. CPU quota and cpuset restrictions determine the configured limit. RAM follows Docker CLI working-set accounting by excluding reclaimable inactive file cache; raw usage is also returned. Missing counters, stopped containers and absent limits produce unavailable values rather than fabricated zero usage. The runtime diagnostic port is read from current Docker port bindings, including after stop/start changes an automatically allocated port.

Monitoring refreshes every five seconds while visible. Docker samples are bounded by a seven-second request deadline and coalesced in a bounded per-service cache for three seconds. Each request checks organization access and container ownership before cache use. Container replacement/restart invalidates the cached generation. No background collector samples inactive services, and no database history is written. API keys require read scope for logs and metrics. Read polling does not renew browser session inactivity expiry. Container logs may contain application secrets.

## Deployment initiator

Deployment History includes **Started by** with the initiating user and, for
bearer requests, the API key's friendly name. Normal deployments, rollbacks and
database-restore bootstrap deployments all record the current caller. Names are
snapshots preserved after renames and key deletion. Older records use the known
user name where available, otherwise “Unknown user”. No API credential is exposed.

Scheduled backups, retention and S3-compatible storage are configured in the same Backups tab. See [Scheduled backups and S3 storage](scheduled-s3-backups.md) for setup, permissions and restore behavior.

GitHub repositories can be configured in the Application Source tab for Dockerfile builds and signed push auto-deploy. See [GitHub Dockerfile deployments](github-deployments.md) for setup, webhook instructions and limits.

Application persistent storage, commands, workers and offline backup/import: [Application storage guide](application-storage.md).

Ferrix v0.2.2 and later support managed offline Application-volume backup schedules, local/S3 retention and restore into a new stopped Application. See [Application storage](application-storage.md#managed-offline-backups-v022).

Applications can also [build uploaded ZIP/tar source archives](source-uploads.md) using a Dockerfile.

## GitHub Dockerfile build arguments

In Source, select GitHub repository and Use my Dockerfile. Enter public Build Arguments as one literal `KEY=value` per line (4096 bytes total). For example, set `VITE_API_URL=https://api.example.com` and declare `ARG VITE_API_URL` in the Dockerfile build stage before `RUN npm run build`. Save and deploy again. Clear the field and save to remove the arguments.

Both GitHub App and manual GitHub builds snapshot these values when queued. Runtime Environment values are separate. Never put credentials here. Source editors can read the values and builds may expose them in logs, image history or client bundles.

## Security Center

Open Operations → Security Center to review saved Trivy results for the current organization. Refresh workspace reloads the current tab and any open scan report without invoking Trivy.

- **Overview** counts Critical and High findings per visible active deployment, including unfixed and excepted findings. Affected Services counts each service with either severity once. Two services using the same image count separately. Review coverage before interpreting a zero count because missing scans and limited inventories leave gaps.
- **Vulnerabilities** searches the findings retained for active deployments. Reports keep up to 200 entries each. The cards still use the full totals.
- **Services** shows the active scan status for each accessible service. A blocked replacement leaves the previous deployment and its counts in place.
- **Exceptions** shows unexpired CVE grants across the organization. Only organization owners and admins can see this list and the Active Exceptions count. Revocation or expiry changes the list without rewriting historical decisions.
- **Scan History** includes blocked attempts, errors and one-time retries. Open a report to review the decision at scan time. A one-time approval does not count as an active CVE grant.
- **Policies** identifies the current organization threshold. Policy changes apply to future scans.

### Scheduled Rescan and CVE expiry reminders

Organization owners and admins with recent verification can change the schedule in Security Center → Policies. Off is the default. Daily and Weekly queue the first batch on the next available scan turn, then every 24 or 168 hours. Missed batches coalesce. Disabling clears queued scans and lets an in-progress scan finish. The worker takes one scan when idle or after five busy cycles under sustained deployment load. A new deployment may wait for the current scan.

The worker scans each active deployment by local immutable image ID. A missing image or scanner error leaves the last usable report in place. Attention means the current policy would block this image after applying valid CVE grants. One-time approvals never carry over. Rescans never redeploy services or change deployment decisions. History retains ten recent attempts per service plus the latest usable result for its active deployment.

Independent of scheduling, the notification worker checks every minute for grants expiring within seven days. Each grant generates one in-app reminder for organization owners and admins. Reminders disappear on expiry or revocation and never go to project webhooks.

## Organization scan policy

Owners and organization admins choose Organization → Overview → Security. Platform admins can also open the target organization in Platform → Organizations. Saving requires identity verification within the last 15 minutes. Activity records the actor, target organization and policy transition.

| Policy | Fixable severities that block activation |
| --- | --- |
| Strict | MEDIUM, HIGH, CRITICAL |
| Recommended (default) | HIGH, CRITICAL |
| Critical Only | CRITICAL |

The worker reads the organization policy once when a scan starts, including on rollback. Existing containers and past decisions are unchanged. Scanner errors always stop deployment. Findings without fixes remain visible. A successful scan does not prove an image is free of vulnerabilities.

In Deployments, choose Show report under Image scan. Review the image ID, policy, blocking count, CVE, package and versions. Reports display up to 200 findings, prioritizing blocking entries when truncated. The decision uses all findings. Older reports use Recommended.

### Scan exceptions

Prefer rebuilding with updated packages. Only fixable MEDIUM or HIGH blockers can be excepted. Fixable CRITICAL findings and scanner failures always block activation.

- **CVE allowlist.** In the same Security panel, enter the exact image ID from the report (sha256 plus 64 hex digits), CVE, reason and future expiry in local time. Verify your identity before saving. A grant covers that image across the organization, including rollbacks, while active at scan evaluation. Revoke it in Security. Expiry and revocation leave running containers unchanged.
- **Deploy anyway.** Platform admins can open Platform → Organizations, select an organization and review Blocked deployments under Overview without switching memberships. Show report opens the latest blocked scan for a service. Approval requires the same checks as an organization retry. Ferrix verifies the platform role again at execution and records `organization.platform_scan_override_approved` in the target organization’s Activity. This grants no other service access. An organization owner or admin can open the latest blocked deployment report and approve one retry. Review every blocker, acknowledge the risk, give a reason and enter your password and MFA code if enabled. Incomplete reports, start operations and previous overrides are ineligible. The new deployment uses the pinned local image and original configuration. Trivy scans again and checks the approver's access and the 15-minute window. A new blocker needs its own approval. Rebuild if the local image is gone.

Reports distinguish allowlisted findings from one-time approvals. Activity records adds, revocations and approvals. Keep secrets out of reasons.

### Example Bun and Vite build

For an application that serves compiled web assets from `dist`, adapt these paths to your project. Use a supported, reviewed base image and update its digest regularly.

```dockerfile
FROM oven/bun:1-alpine AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1-alpine
RUN apk upgrade --no-cache
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY --from=build /app/dist ./dist
COPY server.ts ./
USER bun
CMD ["bun", "server.ts"]
```

Exclude secrets and local dependencies with `.dockerignore`. Upgrade vulnerable application packages in the lockfile separately. Rebuild and review the next report.

## Workspace reports

Deployment Center includes failed and blocked attempts. The Active link identifies the current deployment even when its replacement failed. Filter by status and creation time or search for a service, image, deployment ID, commit or trigger. Cards count the entire filtered result, including other pages.

Resource Analytics ranks services by average CPU cores or working memory in MiB. The one-hour, 24-hour and seven-day windows use retained service samples, excluding errors and deployment markers. A dash means the metric is missing. Peaks reflect sampled values. Change subtracts the first half’s average from the second half’s average for each metric. Totals add service averages, so services with different lifetimes may contribute to the same total.

Both reports use the current organization's service permissions. Refresh workspace preserves search and filters. While visible, Deployment Center and Backup Verification refresh every 30 seconds when idle. They refresh every 10 seconds when the filtered results include queued or running work, or when either of those status filters is selected. Resource Analytics refreshes every minute. Use Refresh workspace for an immediate update.

## Backup Verification

Organization owners and admins can select Verify for a successful, retained service backup. Verify identity within 15 minutes of submitting the request. The worker rechecks membership before reading the archive. Local files are read through a read-only Docker mount. S3 checks stream the original object using the saved destination and can incur transfer charges. Queued deployments have priority over new checks. Verification shares the deployment worker and may delay other work for up to ten minutes per check.

- **Verified** means both byte length and SHA-256 matched the saved manifest at the time shown.
- **Mismatch** indicates different contents or length. Preserve other backups and investigate before relying on this copy.
- **Error** means verification could not complete. Check access, retained storage and worker health, then try again.

The page shows the most recent check per backup. Verification never restores data, restarts a service or changes retention. Continue separate restore drills to test recovery. Platform snapshots and project bundles are outside this check.
