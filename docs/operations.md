# Operational features

All automation is opt-in. Existing installations receive disabled policies on migration.
UI labels and documentation use English; dates are displayed in the browser's locale.

## Platform configuration backup and recovery

Platform administrators can use **Platform Settings → Backup & recovery → Download
encrypted platform backup** after recent identity verification. Keep the downloaded
`.fcp` file and its recovery key in separate, private off-host locations. The server
does not retain the recovery key. Anyone holding both can recover installation secrets.

The authenticated XChaCha20-Poly1305 snapshot includes a consistent PostgreSQL view of
users, organizations, projects, environments, domains, settings, encrypted credentials,
uploaded sources and operational records, plus the original installation encryption
key and a whitelist of host-specific ingress settings. Export is limited to 64 MiB of
uncompressed snapshot data; large uploaded sources or stored backup artifacts can
exceed this limit. The export does not stop deployed containers.

This is not a VPS image. Back up service database contents, named volumes, Docker
images, Caddy certificate volumes and customized `.env`, Compose and Caddy files
separately. The API does not mount/read arbitrary host configuration files. Standard
installation files can be reinstalled from the matching release. Keep original
customizations and external S3 archives off-host as well.

Recovery is deliberately offline and refuses an installation containing users,
organizations, projects, services or saved platform settings. It also refuses running
containers whose service IDs appear in the snapshot. Use a fresh database and stop
Ferrix before recovery. The recovery binary must have the same migration version
list as the snapshot; use the original release/build first, then upgrade normally.
Foreign keys remain enabled throughout recovery. A nullable source-upload relationship
is restored in two phases; deferred constraints are checked before committing.

For a development recovery into an independently created empty PostgreSQL database:

```sh
# Set DATABASE_URL to the NEW empty target database, not your development database.
# Read the key privately; do not put it in shell history or command arguments.
read -r -s FERRIX_RECOVERY_KEY
export FERRIX_RECOVERY_KEY
export FERRIX_RECOVERY_ENV_FILE=/private/recovery/ferrix-recovery.env
./target/debug/ferrix-api --restore-platform /private/recovery/platform.fcp
unset FERRIX_RECOVERY_KEY
```

For a fresh standard VPS installation, start only PostgreSQL and use the matching
Ferrix image as a one-off recovery process. Run from the installation directory.
Create the recovery directory and install the backup with UID/GID 10001 and mode
0700/0600 so the non-root image can read/write it:

```sh
docker compose stop ferrix
install -d -m 0700 -o 10001 -g 10001 /opt/ferrix/recovery
install -m 0600 -o 10001 -g 10001 /path/to/platform.fcp /opt/ferrix/recovery/platform.fcp
read -r -s FERRIX_RECOVERY_KEY
export FERRIX_RECOVERY_KEY
docker compose run --rm --no-deps \
  -e FERRIX_RECOVERY_KEY \
  -e FERRIX_RECOVERY_ENV_FILE=/recovery/ferrix-recovery.env \
  -v /opt/ferrix/recovery:/recovery \
  ferrix --restore-platform /recovery/platform.fcp
unset FERRIX_RECOVERY_KEY
```

The private recovery env file is created with mode 0600 and refuses overwrite. Copy
its **FERRIX_AUTH_KEY** into the new installation's private `.env` before restarting;
keep the target database password and URL. Original ingress settings are included
as a comment for review, not automatically applied to a different host. Never
regenerate the recovered auth key: MFA and saved credentials depend on it.

After recovery, sessions, API keys and pending authentication challenges are removed.
Backup schedules, service schedules, notification webhooks, PR previews and GitHub
auto-deploy are disabled. Pending jobs are cancelled/failed; active container pointers
are cleared. Custom domains require fresh verification. Review data volumes and
configuration, redeploy services, regenerate API keys, then explicitly enable the
automation you still want. A runtime redeploy does not recreate missing application
data. No restore action runs automatically on the existing installation.

## Disk capacity alerts

Platform administrators see a disk warning in the header and in Monitoring/Platform
Settings. Warning starts at 85% and critical at 95%, sustained for two minutes.
The alert clears below 80%; missing/stale readings are marked unavailable rather than
healthy. The persisted state is shared between browser sessions. Docker storage
breakdowns remain available in Monitoring; scanner cache counts under Docker volumes.

Disk capacity is the API host's visible filesystem, not a promise about another host,
remote Docker daemon or Docker Desktop VM. Check that daemon's disk separately when
applicable. Ferrix does not automatically prune images, delete volumes, or remove
backups in response to pressure.

## Outbound notification webhooks

Organization owners/admins can open **Notifications → Notification webhook**. Saving
requires recent identity verification. Choose Generic JSON (for n8n/custom consumers),
Slack or Discord. Enable delivery only after entering the endpoint. Saving does not
send a test message or replay old events. URL path/query credentials are encrypted;
subsequent reads expose only the hostname, format, enabled state and delivery history.
Blank URL edits keep the stored endpoint.

Only public HTTPS endpoints on port 443 are accepted. Every attempt re-resolves DNS,
rejects private/loopback/link-local/metadata destinations, pins the accepted addresses,
and refuses redirects or proxy environment variables. Self-hosted receivers must have
a public HTTPS address. Delivery payloads contain event labels and IDs, not runtime
logs, environment variables, connection strings or backup artifacts.

New in-app notifications enqueue durable, organization-scoped deliveries. Failures
retry up to five attempts with exponential backoff. The configured user's current
membership/ban status is checked at delivery time. Disabling/editing a destination
cancels its queued deliveries; an already in-flight HTTP request cannot be recalled.
Delivery history is retained for 30 days. Receivers must tolerate duplicates, including
a retry after a server crash; `X-Ferrix-Delivery` remains the same for that delivery.

For Generic JSON, verify `X-Ferrix-Signature` as `sha256=<hex>` using HMAC-SHA256
with the displayed signing secret over the exact ASCII timestamp, a dot, and raw body:

```text
HMAC_SHA256(secret, X-Ferrix-Timestamp + "." + raw_request_body)
```

Compare signatures in constant time, reject timestamps older than five minutes, and
deduplicate delivery IDs. Payload fields include `id`, `organization_id`, `project_id`,
`service_id`, `kind`, `title`, `message`, and `occurred_at`. Slack/Discord formats use
provider-compatible bodies with automatic mentions disabled/escaped.

## GitHub pull request previews

Organization managers can enable **Application → Source → Pull request previews**
after saving a GitHub source and generating its webhook secret. Subscribe that webhook
to **Pull requests**, in addition to Push if production auto-deploy is wanted. Production
push auto-deploy and PR previews are independent opt-ins. Enabling previews does not
scan existing open PRs: update/reopen a PR to emit a new webhook event.

Signed `opened`, `synchronize`, `reopened`, and `ready_for_review` events for a non-draft
PR targeting the configured base branch enqueue a preview. The head repository must
be the same as the configured repository; forks and unrelated events are ignored.
A preview builds the exact head SHA, with the existing image scan and readiness gates.
No GitHub comments, statuses or messages are posted. Private-repository tokens remain
server-side and need the same Contents read access as normal source deployments.

Each PR gets its own environment, application ID and automatic `.localhost`/VPS domain
through the existing Caddy gateway. Previews do not copy production environment
variables, custom command arguments, custom health commands, volumes, schedules or
custom domains. They initially use the image CMD and TCP readiness; configure preview
settings explicitly if the application requires more. Ordinary service quota checks
apply, with a maximum of five active previews per template. Preview lifecycle `active`
means the service/deployment was queued, not that its build succeeded: open the preview
service to see Deployment History and its website URL.

Closing a PR, converting it to draft, retargeting it away from the configured base branch, or disabling previews queues removal of its tracked service and empty
environment. Cleanup waits for busy deployments/backups and uses ordinary ownership
checks. User-added volumes are retained, not deleted. Disable previews and wait for
cleanup before changing the template's source or deleting the template. A linked preview
cannot be moved into another environment; merge the PR to update production, or clone
it as an independent regular service. If the policy owner loses permission, operations
stop and an organization manager can save the policy again to recover cleanup.

## Scheduled service operations

Use **Service → Schedule** as an organization manager. Configure separate five-field
Start/Stop cron expressions and an IANA timezone such as `Asia/Kuala_Lumpur`. Policies
are disabled by default and do not transfer when a service is cloned. The service must
already have a deployed container; a scheduled Start never builds or deploys an image.

Runs are persisted and idempotent across restarts. Operations use the same permission,
ban, maintenance, backup, pending-deployment and single-writer protections as manual
Start/Stop. A busy operation retries up to five attempts within ten minutes; occurrences
missed by more than ten minutes are skipped rather than replaying an overnight backlog.
Stop wins if both cron expressions fall on the same future instant. Editing/disabling
cancels queued runs; an already executing control action may complete. Manual controls
do not disable the next scheduled occurrence. The schedule table shows outcomes and
retains finished runs for 30 days.

An independent scheduler checks due operations every 15 seconds, so builds of other
services do not block scheduling. Busy operations on the same service still wait/retry;
this is an operational convenience, not a real-time scheduler. API keys
need `read` for policy/history reads and both `manage` and `deploy` for edits, and remain
restricted to their organization/project. Current account permissions are checked again
when a job executes.

## Container command jobs

Service → Schedule → Jobs adds cron commands, bounded timeout, retries and encrypted
run history alongside the existing Start / Stop policy. See [Container scheduled jobs](container-jobs.md) for image requirements, permissions, recovery and validation.
