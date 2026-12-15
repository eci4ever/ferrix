# Production installation

Ferrix runs as three Compose services: Ferrix (Rust API and compiled React frontend), PostgreSQL 17, and Caddy for HTTPS. Only ports 80/443 are published. PostgreSQL data and Caddy certificates use persistent volumes. The API runs as a non-root user with the host Docker socket's group ID.

## Requirements

- Linux amd64 (Intel/AMD 64-bit) with a public IPv4 address. A custom DNS domain is optional.
- Inbound TCP 80 and 443 available, including the host/provider firewall.
- Root access and curl to download the installer. On Debian/Ubuntu, the installer installs missing prerequisites automatically. Other Linux distributions require curl, openssl, util-linux, CA certificates and timezone data.
- Docker Engine with Compose v2. Automatic Docker installation is limited to Debian/Ubuntu, via Docker's installation script. Existing Docker installations are retained.

The Docker socket grants Ferrix control of the host Docker daemon. Use a dedicated VPS. No development user folders, ports or credentials are used.

## Publish before installing

The installer URL and image are available only after these files are merged and an image is published. Create a version tag such as `v0.1.0` to trigger `.github/workflows/release.yaml`. Tags publish `ghcr.io/eci4ever/ferrix:0.1.0`, `latest` for stable releases, and a full commit SHA tag, for amd64 only. The workflow builds only `linux/amd64` on a native amd64 runner. ARM64 release images are not published. Manual workflow runs require an existing `release_tag` and rebuild exactly that tag's commit without moving it, publishing the same version and SHA tags. Ensure the GHCR package visibility is public so VPS hosts can pull without authentication. A version tag is not a GitHub Release by itself. Full Rust/PostgreSQL and frontend CI runs against the resolved tag commit during release; production verification runs in parallel. Publishing an image requires both to pass. PRs and pushes to main do not automatically run CI; manual CI remains available.

## Install

For a released version, download installer and configuration from the same tag:

```sh
curl -fsSL https://raw.githubusercontent.com/eci4ever/ferrix/v0.1.0/scripts/install.sh -o install-ferrix.sh
sudo env FERRIX_DOMAIN=deploy.example.com FERRIX_REF=v0.1.0 FERRIX_VERSION=0.1.0 FERRIX_TIMEZONE=Asia/Kuala_Lumpur bash install-ferrix.sh
```

After a stable image is published, the convenient interactive form uses main's installer/configuration and the latest image:

```sh
curl -fsSL https://raw.githubusercontent.com/eci4ever/ferrix/main/scripts/install.sh | sudo bash
```

The domain prompt reads `/dev/tty`, so piped installation works. Set `FERRIX_DOMAIN` through `sudo env` for unattended use. The timezone defaults to UTC; set `FERRIX_TIMEZONE` explicitly when desired.

Installation creates `/opt/ferrix/{.env,compose.yaml,Caddyfile}` with root-only access, generates independent database and auth secrets, and waits for Compose healthchecks. HTTPS certificate issuance additionally depends on correct DNS and network access; container startup alone does not confirm public HTTPS. Register the first admin immediately: the first successful signup becomes platform admin. Restrict HTTPS access on TCP 443 to your IP until registration is complete; leave TCP 80 available for public certificate validation.

The installer refuses an existing installation. If startup fails after files are written, inspect logs and rerun `docker compose up` instead of deleting volumes or secrets.

## Operate and update

Use a root shell (`sudo -i`) for the following commands; `/opt/ferrix` is root-only.

```sh
cd /opt/ferrix
sudo docker compose ps
sudo docker compose logs --tail=100 ferrix proxy
```

For an existing stock installation, review the target release notes and finish all deployment, backup, recovery and terminal activity. Run one command to update to the latest stable release and enable UI updates:

```sh
curl -fsSL https://raw.githubusercontent.com/eci4ever/ferrix/main/scripts/update.sh | sudo bash
```

To select v0.2.4 explicitly:

```sh
curl -fsSL https://raw.githubusercontent.com/eci4ever/ferrix/main/scripts/update.sh | sudo env FERRIX_VERSION=0.2.4 bash
```

The bootstrap script comes from `main`; the image and Compose file come from the same resolved release tag. It supports targets from v0.2.4 onward, keeps Caddy/configuration secrets and the existing Compose project identity, and pins the image to an immutable digest. It never sources `.env`, and ignores invoking-shell runtime overrides. Stock Compose files are verified against the source/target releases before replacement. Customized files, infrastructure changes and downgrades require manual migration; the command fails before replacing configuration in these cases.

The command updater reserves the same Docker updater name as UI updates. It downloads the image, checks pending work, stops Ferrix for the bootstrap backup, verifies a PostgreSQL dump and saves configuration under `/opt/ferrix/updates/<job-id>/`, then replaces only Ferrix. PostgreSQL, Caddy and deployed service containers are preserved. The Ferrix UI and gateway-routed sites can be unavailable during the backup/restart. Copy backups off-host and retain separate service-volume backups.

Failed downloads leave the running installation unchanged. Backup failure attempts to restart the original container. Failed replacement attempts recovery to the original Compose and immutable image only when schemas match (or no target startup was attempted); it never automatically restores a changed database. In that case, recover using the matching saved dump and configuration as below. The script reports its backup path and returns a nonzero exit status on failure. A killed command or host outage can require manual recovery; do not remove an active updater container to start a second update.

For manual upgrades, create a backup first:


```sh
sudo bash -c 'umask 077; cd /opt/ferrix; docker compose exec -T postgres pg_dump -U ferrix -d ferrix -Fc > ferrix.dump; tar -czf ferrix-backup.tar.gz .env compose.yaml Caddyfile ferrix.dump; rm ferrix.dump'
```

Keep backups off-host. The `.env` auth key is required to decrypt existing MFA secrets and saved service configuration. Do not regenerate the PostgreSQL password against an existing volume. Compose `down` preserves named volumes; `down -v` destroys them.

Ferrix checks the public GitHub latest stable release at server startup and six hours after each check by default. Platform administrators can open **Platform Settings → General → Ferrix updates** for the running/latest version, release notes, upgrade instructions and the last successful check time. **Check for updates** asks the server to refresh the cache immediately, without restarting Ferrix. Manual attempts are limited to once per 30 seconds across the installation, including failures; overlapping checks are rejected. Organization owners/admins without the platform-admin role cannot access these controls. While mounted and visible, the settings page reads the cached result every 15 minutes and when returning to the tab; it never queries GitHub directly.

When GitHub reports an exhausted quota or sends a retry delay, automatic and manual checks share a cooldown. Ferrix retries automatically using the longer applicable GitHub delay (one minute to 24 hours, five minutes by default). The last successful result remains visible but stale until a successful retry.

Checks use outbound HTTPS to `api.github.com` without credentials. Drafts, prereleases and invalid version tags are excluded. A failed check retains the last confirmed release and marks it as stale; it does not interrupt Ferrix or trigger rapid retries. The cache is in memory, so restarting Ferrix performs a new check. This feature is available from v0.2.3; older installed images must first be upgraded to a version containing it. Ferrix never installs updates automatically.

To update, first inspect the target release's migration/compatibility notes. Edit only `FERRIX_IMAGE` in `/opt/ferrix/.env` to a published version (or immutable image digest), then:

```sh
cd /opt/ferrix
sudo docker compose pull
sudo docker compose up -d --wait --wait-timeout 180
```

Migrations run on API startup. Rolling back an image does not roll back schema changes: restore the matching database backup when a migration is incompatible. Preserve the auth key and credentials. Configuration changes in a new release must be applied deliberately; the installer never overwrites existing configuration.

For recovery on a fresh installation with the original `.env` and Compose configuration, start only PostgreSQL, restore the dump with `pg_restore -U ferrix -d ferrix --clean --if-exists` through `docker compose exec -T postgres`, then start Ferrix and Caddy. Keep the original image version until the restore has been verified.

## Update from the UI

Ferrix v0.2.4 and later support administrator-triggered updates for standard Linux amd64 installations at `/opt/ferrix`, using the local system Docker socket and the production Compose file. The Ferrix container must carry `io.ferrix.self-update=true`, and `FERRIX_SELF_UPDATE=true` must be set (both are included in the updated production Compose file). Development, remote Docker daemons, custom paths and altered service layouts use the manual upgrade procedure.

For an existing stock installation, use the one-command updater above to install the matching image and Compose file and enable UI updates. For manual upgrades, review/install the release's `compose.production.yaml` as `/opt/ferrix/compose.yaml` alongside the new image. Back up the existing file and preserve `.env`, the auth key, credentials, project identity and volumes. Recreate only Ferrix after reviewing configuration changes. Older production Compose files do not enable UI updates just by pulling a new image. Set `FERRIX_SELF_UPDATE=false` to disable the feature.

When a newer stable release is confirmed, open **Platform Settings → General → Ferrix updates**. Review its notes, enter your password and authenticator/recovery code if required, acknowledge the backup policy, then type `UPDATE FERRIX`. This action requires a platform-admin browser session; API keys cannot start self-updates. Finish deployments, backups, project recovery operations and terminal sessions first. Ferrix drains managed lifecycle work and temporarily rejects new mutations while updating. Avoid deployments and GitHub pushes during this window; retry failed API requests and redeliver failed GitHub webhooks after the update.

An independent, digest-pinned official Docker CLI helper survives the Ferrix restart. It downloads the exact official release image, verifies version/architecture and migration compatibility, creates a consistent online PostgreSQL custom-format dump plus copies of `.env`, Compose and Caddy configuration under `/opt/ferrix/updates/<job-id>/`. It then stops Ferrix, pins `FERRIX_IMAGE` to the release's immutable registry digest and recreates only the `ferrix` service. PostgreSQL, Caddy and deployed service containers are not replaced. Website requests using the Ferrix gateway may fail briefly during the Ferrix restart. Service data volumes require their own backups. Keep an off-host copy of the update backups; local backups do not protect against host disk failure.

Progress is retained in the helper container and the UI reconnects while Ferrix restarts. After success, select **Reload Ferrix** to load the new UI. Backups and the root-only `update.log` are retained; administrators manage their retention and free disk space. Raw logs and backup contents are never returned by the update API.

If download or backup fails, Ferrix stays running and the old configuration is kept. If stopping Ferrix fails before configuration changes, the helper attempts to restart it. If the new image fails health checks and its migration version is unchanged, the helper attempts recovery to the old immutable image. When migrations differ, it does **not** roll back the image or restore PostgreSQL automatically. Use the saved configuration and matching dump with the recovery procedure above. A failed update, Docker outage, helper termination or failed recovery may require SSH access; inspect `/opt/ferrix/updates/<job-id>/update.log`. UI updates do not download new Compose/Caddy configuration or update infrastructure images; apply release-required configuration changes manually.

## Local image verification

```sh
docker build -t ferrix:local .
```

To test the production stack, copy `compose.production.yaml` and `deploy/Caddyfile` into a dedicated directory, create its own `.env` matching the required variables, and use a separate Compose project and free proxy ports. Never use the development database or run the VPS installer on a shared development host. `FERRIX_IMAGE=ferrix:local` allows testing a locally built image.

The image contains no Node runtime or Rust toolchain. `FERRIX_STATIC_DIR` enables static frontend serving; local development continues using Vite when it is unset. `/health` is process liveness, not a full database/Docker readiness check. The protected status endpoint reports those dependencies separately.

### Repeatable smoke checks

```sh
# Isolated installer execution with mocked Docker/download commands:
docker run --rm --entrypoint /bin/bash -e FERRIX_INSTALL_TEST=1 -v "$PWD:/src:ro" -v /var/run/docker.sock:/var/run/docker.sock:ro debian:bookworm-slim /src/scripts/tests/install.sh
# Real production stack with private test volumes and loopback HTTPS port 18443:
python3 scripts/tests/production.py ferrix:local
```

The smoke test uses Caddy's internal CA only for localhost verification, creates a disposable database, and removes only its own Compose project and volumes when finished. It requires Compose 2.24.4+ for its test override. Public production HTTPS continues using Caddy's automatic public certificates.

The runtime talks directly to Docker through Bollard. Database volumes require separate data backups; the Ferrix metadata dump does not contain database service data.

## Host a static website

Use **Create Service → Application** with an Nginx or Caddy image containing your
website files. Set the container port to 80 (or the port used by the image),
deploy, then open its automatic HTTPS domain. See the [deployment guide](deployments.md#static-websites-through-application).

## Automatic domains with Caddy

Set `FERRIX_AUTO_DOMAIN=sslip.io` and `FERRIX_PUBLIC_IP` to the VPS public IPv4
address in `/opt/ferrix/.env`. The installer detects the address through
`https://api.ipify.org` unless explicitly supplied. Leaving `FERRIX_DOMAIN`
blank generates `ferrix.<ip-with-dashes>.sslip.io` for the dashboard too.

Docker Applications receive `https://<application-name>.<ip-with-dashes>.sslip.io/`.
No DNS account or custom domain is required. Open the link on the service page.
URLs remain stable across redeploys while the configured public IP is unchanged.
IPv6-only automatic domains are not supported in this version.

Caddy joins the project-owned ingress network and routes Application traffic
to the active deployment's container port. New deployments attach automatically;
redeploy older Applications once after enabling the feature. Databases stay private. Only deployed
Applications can authorize automatic certificate issuance. Public certificate
issuance depends on reachable ports 80/443, public DNS and CA availability.
The website listener on 8081 and Caddy's administration interface are not exposed.

Existing VPS installations must update the image, Compose file and Caddyfile
from the same release, preserve secrets/volumes, add the above settings, then
run `docker compose up -d`. The ingress name defaults to the Compose project
name plus `_ingress`; Ferrix and Caddy must use the same network. If the VPS IP
changes, update `FERRIX_PUBLIC_IP` and restart Ferrix; generated URLs will change.

References: [Caddy forward authentication](https://caddyserver.com/docs/caddyfile/directives/forward_auth)
and [sslip.io DNS and TLS](https://sslip.io/).


### Pinned infrastructure and shutdown settings

New production configurations pin PostgreSQL and Caddy to manifest digests and
set `stop_grace_period: 35s` for Ferrix. Existing installations must apply the new
Compose configuration to receive these settings; replacing only the Ferrix image
from the UI does not update Compose or infrastructure images. Keep PostgreSQL and
Caddy volumes intact. The command updater deliberately rejects infrastructure
configuration changes, including the initial transition from tags to pinned
references: use the documented manual upgrade procedure for that transition.
Future digest update PRs also require reviewing infrastructure rollout and backups.

## Service image scans and container security

Ferrix scans the immutable image for each Application or Database deployment,
including rollback, before creating a candidate or stopping the active instance.
Trivy scans operating-system and supported language packages. The default Recommended policy blocks fixable HIGH and CRITICAL findings. Strict also blocks fixable MEDIUM findings. Critical Only blocks fixable CRITICAL findings. Scanner failures always block activation. The
previous instance remains active. Update the base image/packages and redeploy.
Findings without an available fix remain visible but do not block deployment.
Review [scan exceptions](deployments.md#scan-exceptions) in Activity. Time-limited grants and single retries cannot waive fixable CRITICAL findings or scanner failures.
Deployment History shows scan status and opens a bounded findings report. Older
history is marked Not scanned. A Limited scan means package inventory was absent;
it is not a guarantee that the image is free of vulnerabilities.

The pinned scanner helper receives an exported image, not a Docker socket,
host directory, service environment or credentials. It has a read-only rootfs,
dropped capabilities, a 512 MiB memory limit and one CPU. Allow extra RAM and disk
for scanning: image exports are limited to 2 GiB and each scan to five minutes.
A per-installation vulnerability database cache is retained for later scans;
per-deployment image exports and helpers are removed after completion or recovery.
The first scan requires downloading the scanner image and vulnerability database.
This scan does not replace reviewing application code or updating dependencies.

Application and Database Configuration expose Stop grace period (1–60 seconds),
Run as non-root (a positive numeric UID, optionally UID:GID), and Read-only root
filesystem. Defaults preserve the image's user and writable rootfs; new Application
services use 10 seconds and Database services use 30 seconds. Enable restrictions
only when the image supports them and its persistent data paths use writable
volumes. Read-only services retain a bounded, non-executable writable `/tmp`.
Settings apply on the next deploy. Lifecycle controls honor the grace period of
the deployed container; rollback restores the security settings in that deployment's
snapshot and performs a fresh image scan.

## Application readiness and failed-deployment recovery

Under **Configuration → Advanced runtime settings**, select a health check and a
readiness timeout (5–300 seconds, default 120). Settings apply on the next deploy
and are stored in deployment snapshots, including rollback:

- **Image default:** wait for the image's Docker HEALTHCHECK to become healthy.
  If the image has no health check, require a stable running process.
- **HTTP:** require HTTP 2xx from the candidate's allocated loopback port and the
  configured relative path, for example `/health`. Redirects are not followed.
- **TCP:** require a connection to that candidate's allocated loopback port.
- **Command:** run a JSON argument array inside the container using Docker's
  health check, for example `["test", "-f", "/tmp/ready"]`. There is no implicit
  shell. The check runs as the container's configured user, with a 3-second check
  timeout and 1-second interval. Image/command checks continue through Docker
  after activation; HTTP/TCP checks are deployment readiness probes only.

Workers support image or command checks. Two consecutive successful observations
are required before activation. Readiness time starts after container startup,
separately from pulling, building and scanning. The overall deployment limit is
20 minutes. Deployment progress and failure reasons appear in Deployment History.

A failed candidate does not replace the active deployment. Stateless applications
keep the old container serving traffic. Workers and writable-volume services stop
the previous instance before replacement to prevent simultaneous writers. If the
candidate fails, Ferrix removes it before restarting the previous instance using
its existing image, settings and data volume. Recovery also retries after worker
restart or Docker recovery. A service that was stopped stays stopped. A failed
first deployment has no previous instance to restore. This restores the runtime,
not database/file changes: incompatible schema/data migrations still require a
separate backup/recovery plan. No automatic rollback is triggered for failures
that occur after a deployment has already been activated.

## Additional operations

See [Operational features](operations.md) for encrypted platform configuration
backup/offline recovery, disk capacity alerts, organization notification webhooks,
isolated GitHub PR previews and timezone-aware service schedules.

## Configure domains and Cloudflare Tunnel in the UI

Platform administrators can use **Platform Settings → Domains & Tunnel** after
installing the matching release's Compose and Caddyfile. Saving requires recent
password verification and an explicit review. Settings are encrypted in
PostgreSQL and override the initial environment configuration. They apply to
new deployments immediately and survive restart; existing applications need one
redeploy to join ingress. Changing the suffix changes automatic application URLs.
The dashboard's canonical origin and custom-domain mappings are not rewritten.

- **Public VPS · sslip.io:** enter the public IPv4. Caddy uses public certificates;
  ports 80 and 443 must be reachable. The normal installer already provides this
  initial configuration.
- **Cloudflare Tunnel · your domain:** enter a certificate-covered domain suffix,
  paste a **dedicated, remotely managed Application tunnel** connector token and
  enable the connector. Use a dedicated tunnel: an existing dashboard/SSH tunnel
  with loopback or host-only origins cannot be reused unchanged inside Docker.
  Ferrix does not need a Cloudflare account API token and does not modify DNS or
  published application routes in your account.
- **Private network / local development:** select the existing Caddy listener's
  transport and published port. Use the matching private or local HTTPS Caddyfile
  and trust its public root CA on client devices. HTTP remains available for
  intentionally configured local development listeners.

For Tunnel mode, the UI shows the tunnel-specific proxied wildcard CNAME target
and a published hostname reference. Configure `*.example.com` once in Cloudflare,
with service `http://proxy:8082`. Do not override the HTTP Host Header; Caddy
needs the incoming application hostname. Preserve existing explicit routes and DNS records.
Use a suffix covered by the Cloudflare edge certificate (Universal SSL normally
covers one subdomain level). Every deployed web application then uses
`https://<application-name>.example.com/`; workers and databases receive no website domain.

The release Caddyfiles include port 8082 as a **Docker-network-only HTTP origin**.
Public browser traffic uses Cloudflare HTTPS. The connector-to-Caddy hop is
intentionally HTTP on the isolated Docker network, like Caddy-to-application
traffic. This avoids sharing CA private keys or conflicting public/internal
catch-all TLS policies. Do not publish that port or Caddy's admin API. Direct
VPS applications retain Caddy's existing public HTTPS configuration.
The connector has no Docker socket, host bind mounts or published ports. It runs
as UID 65532, with a read-only root filesystem, dropped capabilities, a 128 MiB
memory limit and half a CPU. A labelled, installation-scoped volume contains only
the connector token (mode 0400); Caddy CA credentials are never mounted. Tokens are not returned through the API or placed in command arguments.
Docker administrators can access Docker-managed credentials, as with other
infrastructure secrets. Allow outbound Cloudflare Tunnel connectivity.

The worker reconciles changes within 20 seconds and restores a configured
connector after API restart. A new replica must log an edge registration before
older managed replicas are removed. **Running** in Ferrix means the container
process is running; confirm **Healthy** and correct published hostname routing
in Cloudflare. A pending connector can indicate image pull, Docker, Caddyfile,
or token problems. Upgrades from older releases must reload the matching
Caddyfile before enabling the connector; UI preflight rejects missing prerequisites.
External, operator-managed cloudflared processes and unrelated routes are never
modified. Disabling the managed connector removes its labelled containers and
credential volumes; uninstall/revoke the token in Cloudflare separately when needed.

Ingress UI settings are intentionally reset during platform-backup recovery so
restoring a backup cannot silently reconnect the original installation's Tunnel.
Review domain settings and supply the intended connector token after recovery.

### Stable automatic application names

Web Applications receive an installation-wide, DNS-safe label from their name, for example
`My Web` becomes `my-web.example.com`. A short suffix is added when a label is already
claimed or reserved. The allocated label is stored permanently: rename, move, restart,
redeploy and rollback do not change it. Clones receive their own label. Non-ASCII-only
names use `application`, and long labels are shortened to fit DNS limits.

The previous `app-<uuid>.<suffix>` URL remains a working alias without a redeploy.
Existing custom preferred domains retain precedence. Workers and databases publish no
website. Domain names do not confer access to project or deployment management.

Before upgrading or enabling automatic domains on a domain you already use, set
`FERRIX_RESERVED_SUBDOMAINS` to a comma-separated list of existing DNS labels outside
Ferrix, such as `blog,coins,exam,cifpec,app`. The dashboard label, common infrastructure
names, and custom-domain claims recorded in Ferrix are protected automatically. Ferrix
cannot discover explicit, proxied Cloudflare DNS records from wildcard DNS alone and
does not use a Cloudflare account API token. Operator reservations are retained in the
database; a later conflicting reservation fails startup rather than silently changing an
Application's URL. Configure them before first allocation. No per-application DNS or
Tunnel changes are needed when the installation wildcard is already configured.
