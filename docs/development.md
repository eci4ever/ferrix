# Development with three macOS users

Each user uses their own clone at `/Users/Shared/Workspace/TS/<user>/ferrix`, where `<user>` is `nmfairus`, `mac2` or `mac3`. The original `/Users/Shared/Workspace/TS/ferrix` is retained as a legacy setup checkout; do not run it alongside the new nmfairus clone because they share a port profile. Use each user's existing GitHub authentication and Git identity; credentials are not copied between users.

| User | API | Web | PostgreSQL | Database | Compose project |
| --- | --- | --- | --- | --- | --- |
| nmfairus | 8080 | 5173 | 5433 | ferrix_nmfairus | ferrix-nmfairus |
| mac2 | 8081 | 5174 | 5434 | ferrix_mac2 | ferrix-mac2 |
| mac3 | 8082 | 5175 | 5435 | ferrix_mac3 | ferrix-mac3 |

From the clone root, run once:

```sh
python3 scripts/setup-dev.py
```

The script detects the current user and creates a private, ignored `.env`. It preserves an existing `.env` by refusing to overwrite it. Vite reads that root file for its port and API proxy; Axum reads it when started from the root. Compose uses it for project identity, PostgreSQL port and database. Volumes and networks are scoped by the Compose project.

```sh
docker compose up -d postgres --wait
cargo run -p ferrix-api
```

In another terminal:

```sh
cd apps/web
npm ci
npm run dev
```

For PostgreSQL integration tests, set `FERRIX_TEST_DATABASE_URL` to the `DATABASE_URL` in your own `.env`. Never point tests at another user's database.

For Docker integration tests, export this clone's `DOCKER_HOST` as well. The Docker CLI can use the selected context while the Rust test process still looks for the system socket. On a shared Mac, verify the socket belongs to the current login before running the tests. Avoid changing the global socket or another user's Docker context.

```sh
export DOCKER_HOST="$(sed -n 's/^DOCKER_HOST=//p' .env)"
export FERRIX_TEST_DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' .env)"
docker compose ps
```

See [Security review](security-review.md) for the control checklist and residual risks.

Stop only your own services with `docker compose stop` from your clone. Do not use `down -v` unless intentionally deleting your own development data. The previous project named `ferrix` and its volume are legacy data; leave them intact until nmfairus chooses to migrate or remove them.

The credentials in Compose are local development credentials. Each user must have Docker access in their own login session. On macOS, availability of Docker/OrbStack across separate login sessions depends on the installed runtime; separate Compose projects isolate resource names, not access to the daemon. Container inventory can still show other users' containers on a shared daemon.

Create one task branch per change, push it, and open a PR to main. Coordinate overlapping work before editing. Only one agent may write to a given checkout at a time.

## Git access in the shared folders

The initial clones were created by nmfairus and grant the named user inherited filesystem access through macOS ACLs. mac2 and mac3 should each run this once in their own login session to mark only their assigned clone as trusted:

```sh
git config --global --add safe.directory "/Users/Shared/Workspace/TS/$(id -un)/ferrix"
```

Do not use a wildcard safe.directory. Existing GitHub credentials and commit identity remain unchanged. Install frontend dependencies using `npm ci` in `apps/web` from each user's login. Setup changes are present locally in each clone and have not been committed or pushed; nmfairus should integrate the canonical setup once, then the other users can reconcile their identical setup changes before starting feature branches.

### Dashboard server clock

The dashboard reads authenticated `GET /api/v1/server-time` for the server timestamp, IANA timezone and current UTC offset. It ticks locally between synchronizations every 60 seconds and synchronizes again when the tab becomes visible. Clock requests validate the session without extending its inactivity expiry. The timezone follows Platform Settings when configured, then a valid `TZ` environment override (for containers), otherwise the server OS, falling back to UTC if unavailable.

## Pull request CI

### Release versions

The sidebar shows the running API version from `workspace.package.version` in
the root `Cargo.toml`. Before tagging a release, update that version and the
`ferrix-api` entry in `Cargo.lock` together, merge the PR, and tag that commit
with the matching `v` prefix (for example `0.3.0` → `v0.3.0`). The API inherits
the workspace version; the private frontend package version is not displayed.
Release CI checks the exact tagged source and lockfile before building or
publishing an image, including manual release runs. A mismatched tag fails
rather than publishing an image whose sidebar reports another version.
Existing published tags are immutable; this change does not rewrite v0.2.0
or replace an already published image. Source builds need an API rebuild/restart
after a version change; installed releases need the corrected image.

### Checks

The `CI` GitHub Actions workflow does not run automatically on pull requests or
pushes to `main`. Run relevant checks locally while developing. GitHub CI runs
when preparing a release, and remains available through **Actions → CI → Run
workflow** for an optional manual check of the selected branch/ref.

The release workflow resolves and validates the immutable release-tag commit,
then passes that exact SHA to the reusable CI workflow. Every checkout in the
called workflow uses that SHA, including manual releases of older tags. Both
Rust/PostgreSQL and frontend checks always run; file-based skipping is not used.
The release's production-image/installer/updater/HTTPS smoke tests run in parallel
with CI. Image publication requires both full CI and production verification to
succeed. A failed or cancelled check prevents the image job from publishing.

Checks include Cargo formatting, Clippy with warnings denied, Rust tests including
ignored PostgreSQL integration tests, archive/updater/agent regressions, frontend
security tests and its production build. Each Rust run uses a disposable
PostgreSQL 17 service/database. No developer `.env` or credentials are used.

When enabling this policy on GitHub, remove the old required PR status checks
`Frontend build` and `Rust checks and PostgreSQL tests` from the `main` branch
protection configuration. Keep the PR/review rules and other protections intact.
Otherwise PRs will remain blocked waiting for checks that intentionally do not
run. The workflow file change does not modify GitHub branch protection itself.

See the [script inventory](../scripts/README.md) for setup, release and integration runners.

Test CI helper scripts locally with Python 3.11 or newer:

```sh
python3 -m unittest discover -s scripts/ci -p 'test_*.py' -v
```

### Docker Swarm inventory

The authenticated Docker → Swarm page has Overview, Nodes and Services views.
`GET /api/v1/docker/swarm` reads Docker info and lists nodes only when the
connected daemon is an active Swarm manager. Ready nodes are counted separately
from scheduling availability (active/pause/drain). CPU and RAM are node capacity,
not current utilization. Node responses include only display fields; labels,
certificates and join tokens are excluded. Inactive, transitional and worker
states display an explanation with unavailable counts rather than invented zeros.
Refresh swarm fetches a new snapshot; this page never initializes Swarm or changes cluster membership.
Services are read from the manager with `status=true` for Docker's running,
desired and completed task counts. The searchable table shows deployment mode,
image, published ports and update state; missing counts stay unknown. Completed
job tasks are displayed separately from running tasks. No service environment,
secret/config references, mounts or labels are returned. An empty manager
inventory is distinguished from unavailable inventory or missing manager access.
Refreshing preserves the selected Swarm view.

System administrators can scale ordinary Replicated services from the Services
table. The confirmation dialog accepts 0–100 replicas and warns that zero stops
all tasks. Global and job modes cannot be scaled here. The POST endpoint at
`/api/v1/docker/swarm/services/{id}/scale` checks the active-manager state and
the inspected service version before updating only the replica count in the
existing spec. Docker receives the same version for its concurrent-write guard
and retains registry authorization from the current spec. Stale versions require
refreshing the inventory. Successful requests trigger a refresh; task convergence
is asynchronous, so refresh again to check the running/desired counts. Timeouts
may occur after Docker accepts an update; check the inventory before retrying.

Restart uses a separate confirmation dialog for ordinary Replicated and Global
services. `POST /api/v1/docker/swarm/services/{id}/restart` requires the same
system-admin, active-manager and optimistic-version checks. It increments
`TaskTemplate.ForceUpdate` without changing replicas, task configuration or the
service update policy. Docker replaces tasks asynchronously; existing connections
may be interrupted. Job modes are excluded to avoid accidentally rerunning work.
The UI reports the request as accepted and refreshes inventory; refresh again
until running/desired counts recover. A service with zero desired replicas stays
at zero after restart. Refresh before retrying failed or timed-out requests.

View logs opens a shadcn dialog with an on-demand snapshot from
`GET /api/v1/docker/swarm/services/{id}/logs`. System-admin and active-manager
checks apply to every read. Docker is asked for stdout/stderr with timestamps,
200 tail lines per task and no follow stream. The read has a five-second timeout,
a 1 MiB received-data budget and a 64 KiB display cap with a truncation notice.
Logs stay plain text (ANSI styling is stripped in the UI); credentials logged by
applications are not automatically redacted. Responses use `Cache-Control:
no-store`. Missing services and empty logs have explicit displays; read errors
include guidance about Docker connectivity and logging drivers. Refresh logs fetches a new snapshot;
closing the dialog aborts the browser request. No tasks are restarted or scaled.

Swarm log dialogs auto-refresh by default, scheduling the next snapshot three
seconds after the previous request completes (no overlapping reads). Pause
auto-refresh cancels the current browser request and retains the last snapshot;
manual Refresh logs still works while paused. Resume fetches immediately.
Hidden tabs do not start new reads, and visible tabs resume polling. Closing
the dialog aborts requests and removes timers/listeners. Transient errors retain
the last successful snapshot with an error notice; 401/403/404 responses clear
it and pause polling. Snapshot timestamps show when data was last received.
Log polling validates sessions without extending their inactivity expiry.

### Host monitoring

Every signed-in user can open **Monitoring** (`/monitoring`) and read host metrics and
retained host history. Docker inventory requires platform administrator access.
Telemetry configuration, Swarm scale/restart and Swarm logs remain restricted to
platform administrators; organization ownership does not grant host mutation rights.

One background OS collector samples CPU, memory, root filesystem capacity, mounted
block-device throughput and non-loopback network throughput every five seconds.
The cache keeps 180 samples (15 minutes) in memory and resets on API restart.
Requests read the cache without running probes. OS collection runs on one dedicated
thread so a slow probe cannot block HTTP requests or create an unbounded queue.
Docker storage uses the configured Docker connection, a three-second timeout and
a separate 60-second cache. Failed probes retain the last reading with an error
and timestamp. The page flags host readings older than 20 seconds.

CPU and memory are the API's OS view, not cgroup limit accounting. Filesystem
capacity is the root mount's total minus available bytes; on APFS this reflects
shared capacity consumption rather than just the read-only system snapshot.
Block I/O deduplicates mounted devices by name; virtual interfaces and layered
block devices can still overlap. The first CPU/rate sample and reset counters
have gaps. Docker storage includes all objects on the connected daemon, including
other projects. It is separate from API-host storage and does not measure Docker
VM disk allocation. Image layers are deduplicated by Docker; build cache remains
separate because it can share image layers. Unsupported volume sizes stay unknown.

Docker storage reads the raw `/system/df` response with a dedicated HTTP client,
leaving the existing Bollard dependency and deployment code unchanged. Bollard
0.20's generated storage model discards the legacy fields still returned by Docker.
The probe honors `DOCKER_HOST` Unix sockets and HTTP/TCP endpoints (defaulting to
`unix:///var/run/docker.sock` like the API). Proxies and redirects are disabled;
responses are capped at 8 MiB and three seconds. Unsupported transports report
unavailable. An HTTP fixture test protects legacy storage-field compatibility.
No database migration is required.

### Delete projects

Organization owners/admins can delete projects from either the card or table
view. The dialog requires the exact project name and blocks projects that still
contain services. `DELETE /api/v1/projects/{id}` enforces the same checks on the
server, scopes access to the active organization and deletes only an empty
project and its environments. The transaction locks the project and environment
rows before checking for services, preventing concurrent service/environment
creation from bypassing the check. Remove services explicitly first; retained
Docker volumes are not removed by deleting the project.

### Project runtime summaries

Project cards poll authenticated `GET /api/v1/projects/service-status` every ten
seconds while the tab is visible. Table view cancels the active request and stops
the timer. Returning to cards starts a new read. The endpoint covers the same 100 latest projects
as the project list and all their environments. It uses one organization-filtered
Docker inventory with a five-second timeout and verifies active container IDs and
ownership labels. Polling does not renew session inactivity expiry.

Running means an active running container without an unhealthy/starting check.
Stopped includes exited/created containers. Failed includes dead/unhealthy or
missing activated containers and failed first deployments. A failed redeployment
does not count as failed while the previous active container is running. Other
includes undeployed, starting, restarting, paused and unknown states. If Docker is
unavailable, affected projects show unavailable instead of zero counts. These are
service counts, not deployment counts; no schema migration is needed.

### Home summary

Authenticated `GET /api/v1/home-summary` returns counts for the session's active
organization, including ordinary members. Projects and services cover all rows,
independent of the Projects list's 100-row limit. Service totals include
applications and databases across every environment.
Deployments count requests created in the last 24 hours, broken down into
succeeded, failed and queued/running. Projects created in the last seven days
are counted separately.

The same response includes `recent_projects` with up to five visible projects
ordered by creation time and ID descending. Each row includes its ID, name,
description, creation time and visible service count. Projects with no visible
services have a zero count. Home and Refresh workspace avoid fetching the full
Projects list. Opening Projects for the first time loads that list separately.

Needs attention counts services whose latest deployment (creation time, then ID)
failed, regardless of age; a newer successful or pending deployment clears that
service from this list. Undeployed services are not failures. Up to five affected
services are returned with project IDs for navigation; the count is uncapped.
This is deployment history, not live container health. No Docker probe or
host-wide data is used. A single SQL statement gives all counts one snapshot.

### Data tables and service cards

Containers, Users, Sessions and Deployment History share a TanStack Table v9 adapter rendered with shadcn Table, InputGroup and Button components. It provides case-insensitive search over accessor values, sortable headers with `aria-sort`, ten-row pagination, stable record IDs and empty results. Sorting/search reset to page one; data refreshes preserve the current page where possible and clamp it after removals. Actions keep the original row ID after sorting/filtering. These operations apply to the API records already loaded, not server-side pagination; deployment history remains limited to the latest 30 records. Tables scroll horizontally inside their container on narrow screens.

Project services remain cards. Their title anchor covers the card for pointer/keyboard navigation and browser open-in-new-tab behavior; Delete remains a separate button above that link. There is no Open button. Browser tests exercise table sorting/search/pagination, correctly targeted actions, card navigation/deletion and mobile overflow.

### Cargo cache in GitHub Actions

The Rust job restores Cargo registry/git dependencies and compiled dependency artifacts through `Swatinem/rust-cache`, pinned to a reviewed commit. The action runs after installing stable Rust and uses that same explicit toolchain for its cache key. Compiler version, Cargo manifests/lockfile and Rust build environment contribute to cache invalidation.

Successful `main` runs save the reusable cache; PRs restore it without saving their own branch copies. A push to `main` warms the default-branch cache for future PRs. The first run or a toolchain/dependency change may still require compilation. Formatting, Clippy and all integration tests always run; Docker/database startup and test workloads are not cached. Installed Cargo binaries and the project’s own compiled crates are excluded by the action settings/defaults; compiled dependency artifacts remain cached.

This cache is stored in GitHub Actions, not developers’ local clones. Local `.env`, auth keys, PostgreSQL/Docker data and volumes are not cache paths. No local development configuration changes are needed.

## Automatic website domains

For an existing clone, run `python3 scripts/setup-domains.py` once. Fresh
`setup-dev.py` setups include these settings. Start the private public-site
listener by restarting the API, then start Caddy:

```sh
docker compose --profile websites up -d proxy
```

| User | Private website listener | Local Caddy HTTP |
| --- | --- | --- |
| nmfairus | 8090 | 80 |
| mac2 | 8091 | 9081 |
| mac3 | 8092 | 9082 |

Docker Application pages show an **Automatic domain**.
Use **Open website** to run JavaScript, modules, forms and root-relative assets
on a separate origin. Local URLs use `<application-name>.localhost:<port>`. Port 80 is omitted from nmfairus URLs, so they open as `http://<application-name>.localhost/`
Port 80 is reserved for nmfairus; mac2 and
mac3 retain their separate ports to avoid conflicts.
UUIDs remain stable across redeploys.
Deploy an Application first. Applications deployed
before automatic domains were configured need one redeploy to join ingress.
Database services are not automatically exposed.

The ingress network and its ownership label are scoped to the Compose project.
Never reuse another user's network. Use the Application's automatic URL for
interactive testing.

`python3 scripts/tests/automatic-domains.py` exercises real Caddy, Docker and
Playwright with disposable resources in the current user's database. It also
checks the production HTTPS routes with a test certificate authority; public
DNS and ACME issuance require a real VPS.

### Local HTTPS

The nmfairus profile uses HTTPS on port 443 and redirects HTTP on port 80.
Automatic URLs become `https://<application-name>.localhost/` and
`https://<application-name>.localhost/`. Other users retain their isolated HTTP ports.
`FERRIX_WEBSITE_HTTPS=true`, `FERRIX_WEBSITE_HTTPS_PORT=443` and
`FERRIX_LOCAL_CADDYFILE=Caddyfile.local-https` select this mode.
Caddy stores its local certificate authority in the project-scoped
`ferrix_caddy_data` volume. Preserve this volume so the trusted root stays stable.

Copy only the public root certificate (never its private key) from the proxy:

```sh
docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt /tmp/ferrix-local-root.crt
security add-trusted-cert -r trustRoot -k "$HOME/Library/Keychains/login.keychain-db" /tmp/ferrix-local-root.crt
```

macOS may request permission to trust the certificate. Restart the browser
after installing it. Firefox with a separate trust store may need its own
certificate import. Trust applies to this user's local Caddy authority.
See [Caddy local HTTPS](https://caddyserver.com/docs/automatic-https#local-https).

### Local authentication address

Open the dashboard at the exact `FERRIX_AUTH_ORIGIN` from your `.env`. Vite
redirects document visits from equivalent loopback names (`localhost`,
`127.0.0.1`, `::1`) to that address on the same port, preserving the path and
query. This keeps cookies and form origins consistent for login and account
setup. API requests are not redirected; strict backend Origin checks
remain in place. Other users' ports and production domains are not affected.

### Docker-only scope and retired data

Ferrix supports Application and Database services. Static websites run inside
Applications using Nginx/Caddy images; automatic domains and HTTPS remain.
Shared/student Hosting, Compose services and the dedicated Static Website
service have been removed from the UI, API, runtime and release workflow.

Historical migrations remain unchanged for existing installations. Migration
0009 deactivates publicly registered student accounts; migration 0010 removes
those old accounts/metadata, Compose service records and Static Website stored
releases/files. Administrators, ordinary team accounts, Application/Database
services and their projects remain intact. Cleanup is permanent.

For existing Docker resources, scope cleanup to the current installation's old
Hosting instance label or retired Compose application UUIDs. Remove retired
containers before their labeled volumes/networks. Never use a global prune or
remove another user's resources. Keep PostgreSQL, Caddy certificate storage,
ingress and active Application/Database volumes.

### Database integrity and indexes

Migration 0011 requires every project's `organization_id` and adds a deferred
composite foreign key from `(applications.id, active_deployment_id)` to
`deployments(application_id, id)`. A service cannot activate another service's
deployment or delete its current deployment independently. Activation, redeploy
and cascading service/project deletion remain transactional. Existing orphan
ownership or invalid active pointers stop migration without silently reassigning
or deleting data; fix those records explicitly before retrying startup.

Membership lookups use `(user_id, organization_id)` and organization audit queries
use `(organization_id, created_at DESC)`. Additional expiry indexes support bounded
auth housekeeping, including `LEAST(expires_at, absolute_expires_at)` for sessions
and a partial index on unconfirmed MFA enrollments. Existing tenant/project,
deployment queue and history indexes remain in place.

PostgreSQL regression tests cover invalid ownership/pointers, deferred activation,
cascading deletes, failed-migration recovery, expiry preservation, locked renewals,
bounded cleanup, concurrent cleaners and worker startup/shutdown. Run against your
own test database with `cargo test --test database_integrity -- --include-ignored`.

### Classroom resource assignments

For classroom resource assignments and the opt-in member visibility restriction,
see [Resource permissions](resource-permissions.md). Migration 0033 preserves
legacy visibility by default; no existing member receives new mutation rights.

### Organization deletion and sessions

Deleting an empty, non-default organization moves only the requesting browser
session to an organization the user already belongs to. The default organization
is preferred, then the oldest remaining organization (with its ID as a stable
tie-breaker). Session expiry and recent password verification are unchanged.
Other sessions still using the deleted organization are revoked by the database
cascade. If the requesting user has no remaining membership, their session is
also revoked. The reassignment and deletion commit in one transaction; rejected
deletions leave the session unchanged. Leaving an organization still revokes
sessions using it.

### Service notes

Application and Database workspaces include a Notes tab. Notes are plain text,
shared with members of the service's organization, with a 32 KiB UTF-8 byte limit.
Owners/admins can save or clear notes; members can read them. Do not put secrets
in notes. Updates take effect immediately and do not change deployment settings
or deployment snapshots. Drafts survive switching workspace tabs, but are not
saved until **Save notes** is used.

`GET /api/v1/services/{id}/notes` returns `{ notes, revision }`.
`POST` to the same route requires both fields and the current revision. A stale
revision returns 409 without overwriting saved text. The UI retains the local
draft so the user can copy it before loading the latest saved notes. API keys
require `read` for GET or `manage` for POST; organization role and project scope
remain enforced. Migration 0032 initializes existing services with empty notes.


### Moving and cloning services

Service Overview includes **Move service** and **Clone to environment** dialogs
for organization owners/admins. Destinations are other environments in the same
project. API keys need `manage`; project and organization boundaries still apply.
Both operations reject pending deployments, backup/restore and project maintenance.

Move preserves service identity, notes, domains, history and named data volumes.
Stop the service first. Move removes its stopped active container without deleting
volumes, then clears the active runtime pointer. Deploy again to attach to the new
environment network and create correct Docker labels. Other services, connection
strings and environment variables are not moved or rewritten automatically.

Clone creates an undeployed service from saved configuration, including CPU/RAM,
command, worker mode, storage settings, notes and encrypted environment variables.
GitHub build configuration/token is re-encrypted for the new service; auto-deploy
and webhook credentials/deliveries are reset. Uploaded source archives are copied
to an independently owned upload. Database passwords are regenerated. Runtime
containers, volume contents, domain mappings, history, schedules and restore
lineage are not copied. Review environment-specific connection strings before
deploying. Each clone's storage volume is identified by its new service UUID.

`POST /api/v1/services/{id}/move` accepts `{ "environment_id": "UUID" }`.
`POST /api/v1/services/{id}/clone` accepts the same destination plus optional
`name`. Duplicate destination names return 409; a different project or unknown
environment is rejected. No operation automatically deploys the destination.


## Platform settings and navigation

Workspace contains Home, Projects and Monitoring for every signed-in user. Docker is visible only to platform administrators.
Organization owners/admins see Overview and Members; Members contains the Members
and Invitations tabs. Profile, Security and API Keys live in the account menu.
Platform administrators additionally see Users, Organizations and Settings. Platform
and organization roles are checked independently: being an organization owner/admin
does not grant access to installation settings or host mutations.

Platform Settings (`/platform/settings`) stores an optional IANA timezone, Google App Password, Resend API key or SMTP
configuration, and Google/GitHub client credentials. The timezone changes the shared
server clock on refresh; it does not modify the OS timezone or backup schedules.
Blank timezone uses the existing server default. Saving settings does not send email.
New and regenerated invitations use the selected email provider after the invitation
transaction commits. Google uses `smtp.gmail.com:587` with required STARTTLS and the
sender address as its username; enter a Google App Password. Resend uses the fixed
`https://api.resend.com/emails` endpoint with a sender verified in Resend. Custom SMTP
supports required STARTTLS or TLS with authentication and certificate verification.
Google and GitHub OAuth sign-in are available for explicitly linked accounts.
See [social login](social-login.md) for provider configuration and callback URLs.

Invitation responses include `email_delivery`: `sent` means the provider accepted
the message (not proof of inbox delivery), `failed` means delivery could not be
confirmed, and `not_configured` means sender/provider credentials are incomplete.
All three return the invitation token for private sharing. Messages contain the
organization name, role, two-day expiry, token and `${FERRIX_AUTH_ORIGIN}/signup`;
tokens are not embedded in URLs. A production origin must be reachable by invitees.
A new invitation or Regenerate attempts one send, bounded to 15 seconds, without
holding the administrative transaction lock. No automatic retry queue is used;
Regenerate invalidates the old token and sends the replacement. At most 30 create
or regenerate attempts per user are allowed per 15 minutes. Provider failures do
not roll back invitations. Resend requests use a per-token idempotency key and do
not follow redirects. Logs contain the invitation ID and outcome, never provider
bodies, credentials or tokens.

`GET /api/v1/auth/platform-settings` is platform-admin-only and returns secret
presence flags instead of saved values. `POST` to its `/timezone`, `/email` or
`/social` section requires recent identity verification and the section's current
revision; stale writes return 409. Omit a secret to preserve it; an explicitly empty
string removes it. Migration 0038 stores configuration encrypted with
`FERRIX_AUTH_KEY`, with section-bound authenticated encryption. Keep that key when
backing up or moving the database. These settings do not rewrite `.env`.

Platform Organizations (`/platform/organizations`) lists all organizations, including
ones the administrator has not joined. Admins can create organizations (becoming
owner), edit metadata without acquiring membership, and delete empty non-default
organizations. Deletion requires the exact name and is blocked for the admin's active
organization, organizations with projects, and organizations whose deletion would
leave a platform administrator without membership. User accounts are retained.
The endpoints under `/api/v1/auth/admin/organizations` recheck platform authority
inside the administrative transaction lock for every write.

### Frontend loading budget

Page components use deferred imports so service, Docker, monitoring, account and
platform editors are downloaded when visited. Suspense at the workspace outlet
keeps the sidebar available while a page chunk loads; the existing workspace
loading state covers initial authentication and landing loads. Shared React,
router and UI vendor chunks remain reusable across pages.

Run `npm run test:bundle` in `apps/web` to build production assets and check the
Vite manifest: the entry must stay below 200 kB, its complete static JavaScript
import graph below 850 kB, and every JavaScript chunk below 500 kB (uncompressed).
The check prints raw and gzip totals; these are transfer-size indicators, not
measurements of browser execution time. CSS and fonts are outside this JS budget.

`e2e/bundle-loading.spec.ts` targets production preview assets. Set
`FERRIX_E2E_PRODUCTION=1` and `FERRIX_E2E_URL` to a temporary Vite preview to verify
that page chunks are deferred and navigation stays visible during a delayed
chunk load. It mocks API responses and does not change live development data.

### Activity audit

Every signed-in user can open `/activity` from Workspace. Platform administrators
can search across organizations and filter by organization/user. Organization
owners/admins can see their active organization's activity and filter by user;
members see only their own events in that organization. Cross-organization filters
and another-user filters for members return 403. Platform/admin events stay
platform-only. API keys cannot access the activity endpoint through their route
allowlist. The Security history endpoint retains its array response; ordinary
members now receive only their own history rather than an empty unauthorized view.

`GET /api/v1/auth/activity` accepts `q` (literal, case-insensitive substring, at most
120 characters), optional UUID `organization_id` and `user_id`, and zero-based
`page` (25 rows). SQL applies visibility before search/count/options; count and page
share a statement snapshot and order by timestamp then UUID. Responses use
`Cache-Control: no-store`. Filter choices include up to 500 distinct visible
historical users/organizations. New names are event-time snapshots; legacy rows use names available at migration. Filter UUIDs remain
stable if names change. Historical rows whose identity was already deleted before
migration 0039 remain unknown; lost names cannot be reconstructed.

Coverage:
- Existing transactional authentication, MFA, sessions, invitation, membership,
  organization, platform configuration and API-key events remain in `auth_audit`.
- Profile updates and organization switches now have transactional events too.
- Authenticated mutations outside `/auth/` (projects, services, deployment
  requests, configuration, backups, domains, Docker and related controls) get a
  request event before execution, with outcome updated after the HTTP handler.
  Event data contains only method, fixed route template and the first resource UUID,
  never request/response bodies, query strings, uploaded content, tokens or secrets.
- A failed audit insert returns 503 before the mutation runs. A process interruption
  or failed outcome update leaves a visible `pending` event with unknown outcome.
  HTTP success means accepted/completed by the handler, not necessarily asynchronous
  runtime convergence. Permission rejection before the recorder is not recorded.
- Deployment inserts/status changes record `deployment.queued`,
  `deployment.succeeded` and `deployment.failed` through a database trigger in the
  same transaction, including worker/webhook paths and rollback behavior. The
  resource UUID is the application ID. Existing deployment history is not backfilled.

Migration 0039 adds immutable actor/organization references and name snapshots to
preserve new activity when user/organization foreign keys are cleared on deletion.
It adds indexes without changing shared historical migrations. Audit records are
not removed by auth housekeeping; no retention/deletion endpoint is introduced.

### Platform Organization Detail

Platform Organizations links to `/platform/organizations/<organization UUID>` with
Overview, Members, Invitations and Activity tabs. The detail API reads a consistent
snapshot of metadata and aggregate counts. Members and invitation history load through separate bounded list endpoints. The platform administrator
can edit metadata, change an existing member's organization role, remove a member,
and create/regenerate/cancel invitations without joining the organization or
switching their active browser session. Organization deletion remains available on
the existing list page with its existing protections.

Organization owners/admins and ordinary members cannot access these platform
endpoints. Each write rechecks live platform authority and recent identity under
the shared administrative transaction lock. Member changes preserve the last owner;
promotion requires an active, non-banned member. Removal preserves platform-admin
access, removes only that organization's membership/keys and sessions, and cannot
remove the requesting administrator from their own active organization through this
page. Memberships/sessions in other organizations stay intact.

The endpoint family is `/api/v1/auth/admin/organizations/{id}`: GET returns detail;
existing POST edits metadata. POST to `/members/{target}/role`,
`/members/{target}/remove`, `/invitations`, `/invitations/{invite}/renew` or
`/invitations/{invite}/revoke` always scopes the target to the explicit organization.
No global user role, password, ban or MFA is changed here. Those remain in Users.

Mutations record `platform.member_role_changed`, `platform.member_removed` and
`platform.invitation_created/renewed/revoked` transactionally under the target
organization, with actor and target UUIDs. Overview edits retain
`platform.organization_updated`. Activity fixes its organization filter to the
viewed organization even when the admin clears text/user filters. These platform
audit events retain the existing platform-only visibility rule.

Invitations use the existing provider configuration, two-day expiry, 30-attempt
throttle and post-commit email fallback. Browser send/renew requests allow 30 seconds
for the bounded delivery attempt. Invitation tokens are shown only in the current
page until dismissed. The detail lists invitation history and uses the bounded server list APIs described
below.


### Users and organization lifecycle

Migration 0040 adds last-sign-in and membership-joined timestamps, invitation
history/delivery metadata, and nullable organization limits. Older sign-in/joined
dates stay unknown; they are not guessed from creation dates. Actual successful
session issuance records sign-in time. Platform User Detail shows these dates,
MFA enabled status, active/revoked/expired API-key counts, and a filtered Activity
link. Authentication secrets and API-key hashes are never included.

`GET /auth/members/search`, `/auth/invitations/search` and
`/auth/admin/organizations/search` support literal substring `q` (120 characters),
zero-based `page` (25 rows), and applicable `role`/`status` filters. Platform detail
uses `GET /auth/admin/organizations/{id}/members` and `/invitations` with the same
query contract. Responses contain `items` and `total`, computed in one database
statement. Legacy list APIs remain available; management tables use the bounded
APIs. Member lists are scoped to the active organization, invitation history
requires owner/admin, and platform lists require a platform administrator.

Invitation history contains pending, accepted, expired, cancelled and rejected
records, inviter-name snapshots and last delivery outcome/attempt time. Auth
housekeeping no longer deletes invitations. Deleting the inviter cancels pending
invitations and clears its FK while preserving the name and history. Deleting the
organization still removes its invitations. Records purged before this migration
cannot be recovered. Renewing rotates the existing token and resets delivery
metadata; accepted, rejected and cancelled invitations cannot be renewed.
`POST /auth/decline-invitation` accepts the recipient email and valid pending token,
with throttling; it signs nobody in and invalidates the token. Signup exposes this
action without requiring a password. Invitation actions record target UUIDs in
audit events, including `invitation.rejected` for recipient rejection.

Owners can save member and pending-invitation caps at
`GET/POST /auth/organizations/policy`; organization admins can read them. Platform
admins can read/write `/auth/admin/organizations/{id}/policy`. Writes require
recent verification and record organization-targeted audit events. Blank/null is
unlimited; numeric caps are 1–100000 and cannot be below current usage. Creation,
renewal and acceptance check capacity while holding the shared administrative
transaction lock; failed acceptance leaves no new account or membership. Existing
members can accept without consuming another membership. Required MFA is deferred;
this change does not introduce an organization MFA requirement.

### Production build cache and release promotion

The Dockerfile pins cargo-chef 0.1.78 on the same Rust toolchain for planning,
dependency compilation and the final API build. The recipe layer contains the
manifests/dependency structure, so ordinary Rust source changes can reuse compiled
release dependencies. Compiled dependency artifacts stay in normal image layers
exported by the release BuildKit GHA cache (`release-amd64`, `mode=max`), rather
than mutable target cache mounts that this exporter does not persist. The first
build and dependency/toolchain/profile changes still need a cold compilation.
Builder cache uses disk/cache storage and is excluded from the runtime image.

The workspace release profile strips symbols. This reduces shipped binary
metadata; it does not promise lower runtime RAM or enable LTO.

Release verification builds the amd64 image once with labels, SBOM and provenance,
and uploads it to GHCR by digest without assigning release tags. Tests pull that
exact digest and run the installer, updater and production HTTPS/authentication
smoke checks. Only after verification and full release CI succeed does the image
job promote the same manifest/index to the version and source-commit tags, plus
`latest` for stable releases. Promotion does not rebuild or discard attestations.
A failed verification can leave an untagged registry artifact, but never advances
release tags. Existing releases/tags are not changed by editing the workflow.

Promotion tests run with the other CI helpers:

```sh
python3 -m unittest discover -s scripts/ci -p 'test_*.py' -v
```


### Production image maintenance and shutdown

Production Dockerfile base images and PostgreSQL/Caddy Compose references use
multi-platform manifest digests. `.github/dependabot.yml` requests weekly Docker,
Compose and GitHub Actions update PRs; updates are never merged automatically.
PostgreSQL major-version updates are excluded because they need a data migration
plan. Runtime packages are upgraded from the configured Debian repositories during
build, before installing the minimal runtime tools. Release builds bypass only
the runtime stage cache so APT security updates are refreshed without rebuilding
unchanged Rust/web layers. Digest pinning fixes the base
image identity; it does not freeze APT repository contents.

The production build context allows only manifests/lockfiles, API source and
migrations/templates, frontend source/assets/vendor/configuration, the license and
embedded API documentation. Tests, backups, development files, credentials and
logs are excluded. Add new required build inputs explicitly. The release runs
`scripts/tests/build-context.py`, which verifies actual Docker COPY behavior with
harmless required/excluded sentinel files.

Release verification runs pinned Trivy 0.77.0 against the immutable image digest
and the source lockfile inventories. The second scan is needed because stripped
Rust binaries and bundled JavaScript do not expose their dependency inventories
in an image scan. Scanner or report errors fail verification. Fixable HIGH and
CRITICAL findings block promotion; findings without a published fixed version
remain visible in the full JSON reports and scan summary. Reports are retained
as workflow artifacts for 30 days. A passing gate is not a claim of zero CVEs.

SIGTERM/Ctrl+C signals both listeners and all background workers. Requests,
worker cleanup and database-pool shutdown share one 25-second drain budget,
starting at the signal. Completion exits normally; exceeding the deadline logs
an error and exits with code 1, including if blocking work would otherwise delay
Tokio runtime destruction. Existing durable worker recovery reconciles interrupted
jobs on restart. Production Compose gives Ferrix 35 seconds before Docker's kill
deadline. Production smoke checks a clean exit plus a deliberately stalled static
HTTP response that must hit the bounded application deadline rather than SIGKILL.

The hardening update also moves hickory-resolver to the fixed 0.26 series and ZIP
to the fixed 9.x series. Source ZIP imports explicitly validate local/central
header consistency before extracting any entries, in addition to existing path,
link, duplicate and expansion limits. Regression tests cover valid deflate ZIP,
conflicting headers and traversal, and the DNS fixture checks both address
families plus chunked TXT ownership proof using the upgraded resolver API.

### Service scanner verification

Migration 0042 stores bounded scan summaries and details in deployment history.
The production binary always constructs `DockerImageScanner`; there is no runtime
setting or environment variable to bypass the blocking policy. Lifecycle test
fixtures inject deterministic scanner reports so unrelated container tests do not
change behavior when the upstream vulnerability database changes. Report parsing,
identity checks and enforcement have separate unit tests. Verify the real backend
with isolated Docker services using a patched image, an image with known fixable
severe findings, and an interrupted scanner: only the patched image should activate,
and blocked/error attempts must preserve the previously active container.

### GitHub App deployment connections

The Application **Source** tab supports **GitHub authentication → GitHub App** in
addition to existing public-repository/manual-token sources. Connections are scoped
to the active Ferrix organization and can be created, installed, browsed, bound or
disconnected by organization owners/admins with recent password verification for
writes. An assigned developer can deploy an already-bound service, but cannot
browse the organization's App repositories or rebind its credentials.

Set `FERRIX_AUTH_ORIGIN` to the public HTTPS dashboard origin before connecting.
GitHub must reach the App webhook; a localhost origin cannot complete this setup.
No global OAuth client settings or social-login credentials are used. Choose the
optional GitHub organization name, click **Connect GitHub**, and create the private
App from the generated manifest. Ferrix returns to Source with the new connection
selected. Click **Install App**, select the GitHub account and allowed repositories,
and return to choose repository, branch, build context and Dockerfile. Save source,
enable auto-deploy if desired, and deploy. Unsaved source edits are not carried
through GitHub navigation. Reusable connections are listed within the organization.

The manifest requests Contents/Metadata read and Pull requests read for existing
same-repository preview support. It subscribes to push/PR events; installation
lifecycle events pause auto-deploy on removal or suspension. Tokens used to access
source are narrowed to Contents/Metadata read and the selected repository. Only
App ID, installation/account metadata and encrypted RSA key/webhook secret are
stored. Installation tokens are minted at access/build time, never returned to the
browser, persisted in source snapshots, or passed to Dockerfile build steps.
Existing source archives, immutable-SHA builds, queue/quotas and preview isolation
remain in place. Installation access is checked again when minting tokens.

The authenticated endpoint family is `/api/v1/services/{id}/github-apps` with
`/connect`, `/{connection}/install`, `/{connection}/repositories`,
`/{connection}/branches` and `/{connection}/disconnect`. Repo/branch lists use
one-based `page` (100 items per page) and return `items`/`has_more`; branches also
require the `repository` query parameter. Source save accepts nullable
`connection_id`; App binding rejects simultaneous manual-token input.
`GET /api/v1/github-app/callback` consumes an opaque state bound to the original
session, user, organization, service and phase, expiring after 15 minutes. It
rechecks live authority and validates installation ownership through the GitHub
API. Callback redirects disable caching/referrers; HTTP trace spans omit query
strings containing codes. GitHub API endpoints are fixed to api.github.com, bounded,
and do not follow redirects for App credential operations.

`POST /api/v1/webhooks/github-app/{connection}` verifies HMAC over the original
request bytes, checks the installation, then reuses per-service branch/repository,
revision, delivery deduplication and queue permission checks. The manual webhook
endpoint cannot trigger an App-bound source. Disconnect disables every bound
source, clears pending pushes and removes the saved key; already running builds
are not stopped. Uninstall the App separately in GitHub if no longer needed.
Successful connection, installation, binding, removal and disconnection record
organization-scoped audit events. Migration 0045 adds connections, expiring
flows and lifecycle-delivery records without changing previous migrations.

References: [GitHub App manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest),
[App JWT authentication](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app)
and [installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app).

### Read-only AI Assistant

Workspace → AI has Assistant and personal History tabs. Users can analyze runtime
logs or a selected deployment only for services visible under the existing live
organization/resource permission rules (including assigned viewers). Log viewers
link to Assistant with a service/deployment ID; no log text or secrets are placed
in the URL. Refresh workspace reloads metadata/history while retaining the tab.

Platform Settings → AI configures one installation-wide OpenAI-compatible Chat
Completions provider (base URL, model, key and enabled flag). It is disabled by
default. Only platform admins with recent verification can save settings, using
revision conflict detection and the existing administrative lock/audit. The entire
configuration is encrypted with FERRIX_AUTH_KEY and section-bound authenticated
encryption. Reads return api_key_configured, never the key. Blank keeps the key;
explicit removal requires disabling AI. Changing endpoints requires a replacement
key, to prevent forwarding saved credentials to a different destination.

This first version requires a public HTTPS endpoint on port 443 and a model that
supports max_completion_tokens. Native Anthropic, private-network/Ollama endpoints,
streaming, model discovery, tools and autonomous actions are outside this version.
DNS addresses are checked and pinned per request; private/metadata ranges,
redirects and environment proxies are blocked. Requests have a 45-second timeout,
a 128 KiB response cap and a 32 KiB answer cap; output is plain escaped text.
Provider error bodies are not returned or logged. Each user/organization pair is
limited to ten analysis attempts per fifteen minutes; provider usage is billed to
the configured platform account. There is no monetary budget integration.

Consent is bound to the provider settings revision returned by /ai/status; stale
requests are rejected before DNS/inference, and refreshed revisions clear the UI
acknowledgement. Assistant requires an explicit sharing acknowledgement before sending a question
and server-fetched logs to the configured provider. The UI names the provider host.
Runtime logs reuse Docker ownership checks and a five-second read timeout.
Deployment IDs are matched to the authorized service. Context uses at most 200
lines and 64 KiB; truncation is reported. Common sensitive lines/PEM material and
credential-bearing URLs are omitted, and configured environment values of four
or more bytes from saved/relevant deployment environments are removed. This is
best-effort redaction, not proof that logs are secret-free. Do not record secrets
or include them in questions. No environment configuration or source files are
otherwise supplied to the model, and no tools/shell/deploy capability exists.

Migration 0048 adds ai_analyses. Question, answer, model and context metadata are
encrypted with analysis-ID-bound AAD; raw log context is not stored in history.
History is paginated (25 rows), restricted to the requesting user and active org,
and rechecks current service permission on list/detail. Losing access hides old
analyses immediately. User/service/org deletion cascades history; there is no
automatic retention expiry in this version. Analysis creation adds an audit event
without prompt, logs, response or provider secrets. Database backups include the
encrypted history and depend on retaining FERRIX_AUTH_KEY.

Validation uses a local mock provider plus disposable PostgreSQL schemas; no paid
provider call or production settings change is needed. Run the opt-in integration
with FERRIX_TEST_DATABASE_URL set to this user's own database:

```sh
cargo test -p ferrix-api --lib ai::tests -- --include-ignored
```

The frontend regressions are in apps/web/e2e/ai.spec.ts and exercise consent,
read-only results, History/Refresh, mobile layout and admin-only provider forms.

### Manual release checks

Platform administrators can open **Platform Settings → General → Ferrix updates**
and click **Check for updates**. This refreshes the installation-wide release cache
used by the updater without restarting Ferrix. The sidebar only shows the running
version; update controls are in Settings. `POST /api/v1/releases/check` requires an
admin session and the normal same-origin mutation checks. Scheduled discovery still
runs every six hours. Checks are serialized and manual attempts (including failures)
are limited to one per 30 seconds across the installation. Failure retains the last
confirmed version and marks it stale, disabling update eligibility until a successful
check. Checking never installs an update; the existing password/MFA, backup and typed
confirmation are still required.

### Container command jobs

Migration 0049 adds service-scoped job policies and history. See
[Container scheduled jobs](container-jobs.md) for execution guarantees, GNU timeout
requirements, manager-only browser access and isolated PostgreSQL/Docker tests.

### Shared runtime environment variables

Organization owners/admins manage **Shared variables** in a project's service list,
with separate Project and Environment tabs. Each scope accepts up to 100 unique
`KEY=value` entries and 16 KiB, encrypted using the installation key and bound to
its scope UUID. Keep `FERRIX_AUTH_KEY` stable. Saves use a revision to reject stale
edits and record an audit event without values. Shared configuration endpoints
are manager-only; service developers cannot list the shared stores.

Services opt in with `${{project.KEY}}` or `${{environment.KEY}}` in their own
Environment values, including inside URLs. There is no automatic inheritance,
shell expansion or recursive reference expansion. Shared stores accept literal
values; reference syntax is reserved for service variables. Missing/invalid references or
resolved values exceeding the existing limits reject deployment queueing. A
service developer who can deploy or execute code can use referenced shared
values; use separate projects/environments for different trust boundaries.
Managed database initialization variables and secret-free GitHub preview services
do not inherit these stores. This is runtime configuration, not Docker build args.

Manual and GitHub auto-deploy queue transactions encrypt an immutable resolved
snapshot separately from the editable template. Shared edits apply only to a new
deployment; they do not restart containers or alter queued deployments. Referenced
scope revisions mark active services as having pending changes. Rollback copies
the original resolved snapshot. Application backups and portable project bundles
capture resolved deployed values, retaining their previous restore semantics.
Moving/cloning a service to another environment retains its template; review the
destination's shared values before deploying. AI log redaction includes resolved
snapshot values. Platform recovery preserves shared stores with the installation
key as part of its encrypted control-plane backup.

### In-app documentation

Support → Documentation (`/documentation`) is available to every signed-in role.
The sidebar entry stays above the account menu and version; page search also
includes it. Seven guides cover setup, deployment, configuration, operations,
users/organizations, API keys/automation and troubleshooting. Search matches all entered words against
titles and guide contents without case sensitivity. It performs no API writes.
Guides describe role restrictions rather than granting additional permissions.

Maintain the guide content in `apps/web/src/documentation.tsx` when workflows or
labels change. The page is lazy-loaded independently of Home. Regression coverage
in `apps/web/e2e/documentation.spec.ts` uses mocked role sessions to exercise all
organization roles, search, empty results, Refresh workspace and mobile overflow.
Run with `FERRIX_E2E_URL` set to this user's frontend; use a user-owned Playwright
`--output` directory on shared machines.

Contextual help uses `DocumentationLink` with `/documentation?topic=…` to open
Deployment, Configuration, Operations or Users & Organizations directly. Keep
field formats, limits and consequential warnings next to their controls; place
longer setup steps and background explanations in the matching guide. Topic
selection updates the URL and survives reload; unknown topics use the first
available guide. Search and Refresh workspace retain the current reading state.

### Long table values

DataTable bounds plain string cells and adds full-value disclosure only when
text overflows. `DataColumn.text` accepts `{ lines: 2 }` for messages, `{ short:
12 }` for identifiers and `{ copy: false }` when copying is inappropriate;
`text: false` keeps a plain value unmodified. These options change display only,
not accessors, search or sorting. Numeric values and custom React cells retain
control of their rendering. Dates, badges and action controls are not clamped.

Use `TableText` inside rich cells for each name/email/description separately:
pass the complete `text`, a meaningful `label` and optionally a native Link as
children. Never wrap an entire row or action group in a text trigger. Project,
user/member, organization, Docker and deployment cells demonstrate the pattern.

The ellipsis button offers a focus/hover tooltip and a modal full-value view for
keyboard and touch. Values in the dialog wrap unbroken strings and remain
selectable if clipboard access fails. Escape restores trigger focus. Mobile
scrolling remains within the labelled, keyboard-focusable table region.
Regression coverage: `apps/web/e2e/table-long-text.spec.ts` and `tables.spec.ts`.

### Deployment context in Activity

Activity adds service, project/environment, trigger and version metadata to
permitted service events. Migration 0052 links new queued/succeeded/failed audit
events to the exact deployment in the same transaction. Existing audit rows are
not heuristically matched to a deployment: they can show a live permitted service,
but version/trigger/deployment links remain unavailable without an exact link.
Deletion clears the deployment FK and retains the basic audit record.

Project, service and activity-type filters share the existing organization/user
scope. Service names and deployment metadata require live
`ferrix_service_permission`; existing lifecycle events for an inaccessible service
are excluded, including filter options and search. Members retain the existing
own-activity restriction. Platform administration alone does not override service
membership/assignment checks. Cross-organization links ask the reader to switch
organization before opening. No environment values, credentials or logs are
included in Activity responses.

`/services/{id}/deployments?deployment=<uuid>` returns the latest 30 entries plus
the selected historical revision, only from that authorized service. Activity
links use `/projects/{project}/services/{service}?tab=deployments&deployment=…`
to open its progress directly. Missing/removed revisions have an explicit message.
Permission tests are in the PostgreSQL user/organization management integration;
UI filters, refresh, legacy records and exact-revision navigation are covered by
`apps/web/e2e/activity.spec.ts`.

Documentation search also indexes guide keywords, code samples and reference tables.
The API keys guide at `/documentation?topic=api-keys` contains project scope,
permissions, safe Bearer usage, agent workflow, expiry/revocation and HTTP error
reference. Keep it aligned with `docs/api-keys.md` and the server key policy.

## Frontend query state

Home, Projects, Activity, Users, Organization management, project/service detail, Docker, Monitoring, AI, Profile, Security, Platform Settings, API Keys, container registry metadata, Source and GitHub App selectors use scoped TanStack Query clients. See [frontend state management](frontend-state.md) for cache boundaries, cancellation, mutation invalidation, Refresh workspace and regression tests. Project recovery, capacity, notifications and server time use the same scope. Public login flags use a separate client. Shared variables and notes participate in Refresh without caching their contents.

### Storage worker and Capacity load test

Set `FERRIX_TEST_DATABASE_URL` to your own development database as above.
The test creates a temporary schema and adds 100 projects, 2,000 services
and 1,000 synthetic Docker volume records to the base fixture. It runs five
reconciliation rounds each with and without a storage policy, checks the
in-process Capacity endpoint, then overlaps eight reads with a worker write.

```sh
FERRIX_LOAD_TEST=1 cargo test --locked -p ferrix-api --lib storage_and_capacity_at_scale -- --ignored --nocapture
```

For CPU and peak RSS on macOS, use the test executable path printed by
Cargo on the Running unittests line. Run it directly to exclude compilation.

```sh
FERRIX_LOAD_TEST=1 FERRIX_WORKER_ONLY=1 /usr/bin/time -l "$TEST_BINARY" storage_and_capacity_at_scale --ignored --nocapture
```

Compare medians across runs on the same machine and build profile.
Worker timings include PostgreSQL round trips. Process CPU and RSS include
fixture setup and cleanup, exclude the database server and Docker daemon,
and do not measure live containers or Docker inventory collection.
Ignore capacity timings in worker-only mode.

### Deployment and Trivy load test

Use your local Docker socket and `FERRIX_TEST_DATABASE_URL` as above.
The opt-in test runs ten consecutive deployments of a pinned Ferrix Nginx
image with the real Docker worker, Trivy and the default scan policy. It
requires registry access, Trivy database downloads and a free loopback port.
A policy block fails the test. Review the image and findings before retrying.

```sh
FERRIX_DEPLOY_LOAD=1 cargo test --locked -p ferrix-api --lib sustained_deployments_with_users -- --ignored --nocapture
```

The test creates 64 members and sessions in one disposable schema. Every
500 ms (or after the previous wave finishes), each session reads Home over
loopback HTTP. Each response must show one service and the current deployment
count. Output includes the fixture service UUID, deployment durations and
request p50/p95 in microseconds. The fixture owns its containers, network
and scanner cache. Images can remain in the local Docker image store.

For the report benchmark, run the test executable printed by Cargo directly.
On macOS, compare several runs of the same build profile with `/usr/bin/time`.

```sh
FERRIX_SCAN_BENCH=1 /usr/bin/time -l "$TEST_BINARY" large_report_keeps_late_blockers --nocapture
FERRIX_DEPLOY_LOAD=1 /usr/bin/time -l "$TEST_BINARY" sustained_deployments_with_users --ignored --nocapture
```

The first command measures ten JSON parses and policy evaluations with
10,000 synthetic findings per report. The second includes both HTTP client
and server, fixture setup and cleanup. Neither includes PostgreSQL or Docker
CPU and RSS. Sample the helper separately with Docker stats, filtering by
`io.ferrix.application=<fixture UUID>` and `io.ferrix.scan=helper`.
Short scans may finish between samples. Report cache warmup separately.

### Large workspace soak test

To combine the deployment test above with a large workspace and upload,
use a positive duration in seconds. The last deployment finishes before
the test stops. Without `FERRIX_SOAK_SECONDS`, the original ten-deployment
test still runs against a single service and the pinned image.

```sh
FERRIX_DEPLOY_LOAD=1 FERRIX_SOAK_SECONDS=600 cargo test --locked -p ferrix-api --lib sustained_deployments_with_users -- --ignored --nocapture
```

The large fixture contains 101 projects and 2,001 service records including
one live application. Its uploaded Dockerfile copies a compressible 24 MiB
asset into 16 locations on top of the pinned Nginx base. This adds 384 MiB
of static files to exercise upload, checksum, build, image export, Trivy
and activation. Repeated builds can use cached layers. Keep disk space
available for temporary images and build cache. The fixture removes its
labelled build images during teardown and leaves shared build cache intact.

Use the same environment variables with the direct test executable and
`/usr/bin/time -l` for CPU time and peak RSS. Sample the test process with
`ps -p "$PID" -o rss=,%cpu=,time=` and the local database container with
`docker stats --no-stream "$(docker compose ps -q postgres)"`. Docker CPU
percentages can exceed 100% when several cores are busy. Record traffic time
and completed requests alongside latency. The test waits for all 64 replies
before starting another wave, so slow responses also reduce throughput.
Compare identical durations on an otherwise idle host. This measures Home
traffic during deployment and does not model 2,001 running containers.

### Concurrent reads and writes across organizations

Set `FERRIX_TEST_DATABASE_URL` and the Docker socket for your local clone.
Run the following from the repository root.

```sh
FERRIX_MIXED_SECONDS=600 cargo test --locked -p ferrix-api --lib projects::mixed_load -- --ignored --nocapture
```

The HTTP test uses a disposable schema, 4 organizations, 100 seeded projects,
2,000 service records and 64 independent sessions. Two organizations restrict
member access. The warmup checks denied cross-organization reads and deletes,
denied member writes, and viewer revocation and restoration while traffic is
active. It checks Home, Projects and project runtime status. The timed waves
use 56 Home or Projects reads and 8 create/delete pairs on empty projects.
The test checks organization-specific names, visible service counts, write
responses and final project totals. Service records do not start containers.

Waves start at most four times per second and wait for all responses. Without
the duration variable the test runs two waves. Latency includes loopback HTTP.
The write percentile covers both requests in a pair. Compute requests per
second as `(reads + 2 * write_pairs) * 1000 / ms`. Warmup is excluded from
latency and throughput. A separate regression test simulates revoking an
admin role, switching sessions to another organization and revoking a key
between authentication and the write transaction.

For CPU and memory use the same process and Docker measurements as above
with the compiled test binary and filter `mixed_organization_traffic`.
