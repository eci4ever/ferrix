# Private container registry connections

Ferrix can pull private Application images from GHCR, Docker Hub and custom Docker-compatible registries on the connected Docker server.

## Set up a connection

1. As an organization owner or admin, open **Organization → General → Registries**.
2. Add a connection name, registry hostname (for example `ghcr.io`, `docker.io` or `registry.example.com:5443`), username and password/access token. An HTTPS URL is also accepted. Verify your identity in **Security** if requested.
3. Use a dedicated, least-privilege token that can only pull the necessary repositories. The token's account must have access to the private image. For Docker Hub, use the Docker ID as username and an access token as password; for GHCR, use the GitHub username and a token authorized to read the package.
4. Save the fully qualified image in the Application's **Configuration**, for example `ghcr.io/acme/web:v1`.
5. In **Source → Registry authentication**, select the matching connection and save it, then deploy.

Public images use **Anonymous (public image)**. Connections belong to the active organization. Platform administrator status alone does not grant access to another organization's credentials. Organization members with an Application developer assignment can deploy using that service's selected connection; only organization owners/admins can attach, change or manage connections. Give tokens access only to repositories these developers should be allowed to deploy.

The hostname is immutable: create another connection to change servers. Blank username/token fields on edit preserve their existing values. Rotation is checked against a revision to prevent concurrent overwrites; a conflicting draft remains in the form so it can be copied before reloading. No credential is returned by read APIs. Writes require recent identity verification and produce audit events without credential values.

## Pull and lifecycle behavior

The connection ID is snapshotted when an image deployment is queued. Both queueing and execution check that the image hostname matches the connection. Credentials are read at execution time, so rotating a token also fixes queued pulls. Detaching a service affects future deployments; already queued deployments retain their selected connection.

Only the Application image pull receives Docker's `X-Registry-Auth` header. Source archives, GitHub/Dockerfile builds, scanners, managed database images and helper containers do not receive registry credentials. Private Dockerfile base images and pushing images are outside this version's scope. Docker error responses are replaced by generic deployment errors.

Ferrix accepts hostnames or HTTPS URLs and rejects HTTP URLs, embedded URL credentials and paths. The Docker daemon controls HTTPS negotiation and certificate trust; Ferrix does not change its trust or insecure-registry configuration. Use HTTPS registries and trusted certificates in production. A Docker daemon configured to allow an insecure registry can still fall back to HTTP, so configure the daemon accordingly.

Registry pulls resolve to immutable local image IDs. Rollback uses the original local image without contacting the registry. Keep those images available for rollback. Changing a service's registry selection marks its image configuration as pending. Clones within the same project retain the connection selection.

Detach all services and wait for queued/running deployments before deleting a connection. Deleting removes its encrypted credentials and clears historical connection references; local-image rollback remains available. Passwords are encrypted with the installation auth key and an organization/connection-specific authenticated context. Keep `FERRIX_AUTH_KEY` backed up. Full encrypted platform backups include connections; portable project/application backups do not include registry credentials, so reconnect private images separately after import.

## API

Authenticated browser requests use the exact configured Origin. Registry management is unavailable to API keys; existing deployment API keys can deploy services whose connection an owner/admin has already selected.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1/registries` | List active-organization connection metadata |
| POST | `/api/v1/registries` | Create with `name`, `server`, `username`, `password` |
| PUT | `/api/v1/registries/{id}` | Update with the same fields and current `revision`; hostname cannot change |
| DELETE | `/api/v1/registries/{id}` | Delete an unused connection |
| GET | `/api/v1/services/{id}/registry` | Read selected connection metadata and `can_manage` |
| PUT | `/api/v1/services/{id}/registry` | Select with `registry_id`, or detach with `null` |

## Local verification

`python3 scripts/tests/private-registry.py` starts an authenticated, self-signed TLS registry on a Docker-assigned loopback port, pushes an Alpine fixture using a temporary Docker CLI config, removes its local tag, verifies anonymous rejection and authenticated pulling through Ferrix, then removes the fixture container, its anonymous storage, image tag and temporary credentials. It uses only this clone's development PostgreSQL database with a disposable schema. Docker loopback registry handling must support the temporary self-signed certificate; no daemon settings are changed. Set `DOCKER_HOST` for this user's daemon if needed.

`python3 scripts/tests/services-ui.py` runs the browser suite against disposable schema/ports; the registry UI tests cover creation, selection, rotation, deletion, conflicts, refresh and member visibility. Rust tests additionally cover encryption context, cross-organization access, developer/viewer permissions, fresh identity, snapshot/rotation behavior, deletion locks, hostname mismatch and Docker protocol credential/redaction assertions.
