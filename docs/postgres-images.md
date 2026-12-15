# Managed PostgreSQL image updates

Managers can select a local immutable image ID for PostgreSQL, as for MariaDB.
Load the maintained PostgreSQL 17 image into the deployment server's Docker
daemon, then use its image **ID**, not its registry manifest digest, in
Configuration → PostgreSQL image ID. Blank uses the saved registry selection:
a digest-pinned patched image for new services, or `postgres:17-alpine` for legacy
services. Saving a legacy service does not adopt a new default. See
[patched database images](../deploy/database-images/README.md).

Retain PostgreSQL major version 17, the official entrypoint, PostgreSQL tools
and `/var/lib/postgresql/data`. Do not point an existing data volume at a new
major version. Test initialization, restart and backup/restore compatibility
and take an independent backup before replacing an active image.

The selected image passes through the normal immutable-image Trivy scan before
activation. Findings blocked by the organization scan policy and scanner errors stop the
deployment. Credentials, volume ownership and network isolation are unchanged.
Missing local images fail clearly; they are not silently replaced by the default.
Existing deployments and rollback retain their original image/config snapshots.

This fixes the previous restriction that rejected a PostgreSQL image override
even when its ID was valid. MongoDB and Redis overrides remain unsupported.
