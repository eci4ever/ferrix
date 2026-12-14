# Patched database images

These amd64 images preserve the official entrypoint and data directory. They update operating-system packages and replace affected bundled dependencies without disabling Ferrix image scanning.

| Target | Database line | Patches |
| --- | --- | --- |
| `postgres` | PostgreSQL 17 | Alpine packages and gosu rebuilt with Go 1.27.3 |
| `mariadb` | MariaDB 11.4 | Ubuntu packages and gosu rebuilt with Go 1.27.3 |
| `redis` | Redis 8 | Alpine packages |
| `mongodb` | MongoDB 8 | Ubuntu packages, gosu, MongoDB tools 100.20.1 with x/net 0.62.0, js-yaml 3.15.2 |

Build from the repository root:

```sh
docker build --platform linux/amd64 --target postgres \
  -f deploy/database-images/Dockerfile \
  -t ferrix-patched/postgres:20261207 .
```

Repeat for the other targets when required. Base images and source revisions are pinned; distribution package updates still resolve from their repositories at build time. Record the resulting immutable image IDs and rescan every build. A passing scan on one date is not a permanent security guarantee.

Run isolated compatibility tests on the Docker host:

```sh
python3 scripts/tests/database-images.py --engines postgres,mariadb,redis,mongodb
```

The test creates temporary containers and volumes with unique names, publishes no ports, and checks initialization, persisted restart, backup and independent restore. It removes only its own fixtures. It does not mount production data.

New PostgreSQL, MariaDB, MongoDB and Redis services snapshot verified public
GHCR references from `apps/api/src/deployments/services/database_images.rs`.
Every reference includes an immutable digest. Ferrix pulls and scans the selected
image before activation; fixable HIGH/CRITICAL findings and scanner errors still
block deployment. Publication-time scans never replace deployment-time scanning.

Existing services and deployment/backup snapshots do not adopt new defaults.
Missing `registry_image` remains absent on read, save and redeploy. Credentials,
volumes and image choices remain unchanged. Clones retain the source image choice;
backup restore retains the captured image. Do not redeploy new registry snapshots
with older Ferrix binaries that do not understand `registry_image`.

Configuration displays the saved registry image. PostgreSQL and MariaDB still
support a compatible local immutable image **ID** override, taking precedence
over that registry choice and passing the same scan gate. Clearing the override
returns to the service's saved registry selection (or its original upstream image
for legacy services). MongoDB/Redis local overrides remain unsupported.

Service/deployment `image` metadata retains the upstream engine identifier for
compatibility with existing backup queries. The actual registry selection lives
in encrypted `registry_image` snapshots; the resolved Docker image ID is recorded
in Deployment History.

Before updating a production database:

1. Verify engine and major-version compatibility, available space, and that no deployment or backup job is active.
2. Take a logical backup and test restoring it into an isolated volume.
3. Stop dependent writers. Record table row counts and data fingerprints, take a fresh logical backup, and optionally take a cold volume archive after a clean database stop.
4. Deploy the scanned image using the existing volume and unchanged credentials. Never attach two running database instances to the same data directory.
5. Verify data fingerprints and database readiness before restarting applications. Check their database-dependent pages and existing domains.

Keep the previous image, private configuration backup and data backups until the update is accepted. Restoring a cold archive requires stopping all writers and the database first; do not overwrite an active data directory.

## Registry publication

The **Database images** workflow builds all four `linux/amd64` targets on a native
amd64 runner. It runs the same fixable HIGH/CRITICAL vulnerability gate used by
Ferrix, then checks initialization, persisted restart and independent restore.
Only passing images are pushed to `ghcr.io/eci4ever/ferrix-database-<engine>`.
The tested image is tagged and pushed without rebuilding.

Trigger publication with a `db-images-*` Git tag (or run the workflow manually
once available on the default branch). Version tags use the source commit's
first 12 hex characters; an existing version is never intentionally overwritten.
Each job retains its scan report and immutable registry reference. New GHCR
packages must be public before selecting their digests as Ferrix defaults; verify
an anonymous pull from a Docker configuration without credentials.

Publication does not update running database containers or the Ferrix release.

### Ubuntu image refresh

[Publication and scan evidence for the December 14 refresh](https://github.com/eci4ever/ferrix/actions/runs/49246948193)
uses source tag `70e5d4391b53`.

For a targeted rebuild, run the Database images workflow with `targets=ubuntu`.
This publishes MariaDB and MongoDB only. The default selection and tag builds
still cover all four engines. Both Ubuntu targets require successful repository
updates and check that libc-bin and libc6 are at least 2.39-0ubuntu8.13 before
scanning. Revisit that minimum when changing the Ubuntu base release.

After publishing, verify the public digest references in the workflow artifacts
with an anonymous pull. Update only the matching defaults in
`apps/api/src/deployments/services/database_images.rs`. Services created before
this change keep their saved references, including services whose first deploy
was blocked.

### First published images

[Publication and scan evidence](https://github.com/eci4ever/ferrix/actions/runs/47806988431)
for all four public amd64 packages. Version tag: `3f37c98476bb`; Ferrix uses
immutable digest references, not this tag.

| Engine | Package |
| --- | --- |
| PostgreSQL 17 | `ghcr.io/eci4ever/ferrix-database-postgres` |
| MariaDB 11.4 | `ghcr.io/eci4ever/ferrix-database-mariadb` |
| MongoDB 8 | `ghcr.io/eci4ever/ferrix-database-mongodb` |
| Redis 8 | `ghcr.io/eci4ever/ferrix-database-redis` |
