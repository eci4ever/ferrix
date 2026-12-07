# Patched database images

These optional amd64 images preserve the official entrypoint and data directory. They update operating-system packages and replace affected bundled dependencies without disabling Ferrix image scanning.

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

For an existing PostgreSQL or MariaDB service, select the compatible immutable local image ID in **Configuration**, save, then **Deploy**. Ferrix scans that image and records the result in Deployment History. MongoDB and Redis currently use Ferrix's default images; these build targets do not add a custom-image setting for those engines.

Before updating a production database:

1. Verify engine and major-version compatibility, available space, and that no deployment or backup job is active.
2. Take a logical backup and test restoring it into an isolated volume.
3. Stop dependent writers. Record table row counts and data fingerprints, take a fresh logical backup, and optionally take a cold volume archive after a clean database stop.
4. Deploy the scanned image using the existing volume and unchanged credentials. Never attach two running database instances to the same data directory.
5. Verify data fingerprints and database readiness before restarting applications. Check their database-dependent pages and existing domains.

Keep the previous image, private configuration backup and data backups until the update is accepted. Restoring a cold archive requires stopping all writers and the database first; do not overwrite an active data directory.
