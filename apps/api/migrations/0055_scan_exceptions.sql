-- The immutable Docker image ID is required even for organization grants.
CREATE TABLE scan_allowlist (
    id uuid PRIMARY KEY,
    organization_id uuid NOT NULL REFERENCES auth_organizations(id) ON DELETE CASCADE,
    image_id text NOT NULL CHECK (image_id ~ '^sha256:[a-f0-9]{64}$'),
    cve text NOT NULL CHECK (cve ~ '^CVE-[0-9]{4}-[0-9]{4,19}$'),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    created_by uuid REFERENCES auth_users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    UNIQUE (organization_id, image_id, cve)
);

-- Each approval is consumed by a single new job, never by another retry or rollback.
ALTER TABLE deployments ADD COLUMN scan_override_of uuid UNIQUE;
ALTER TABLE auth_audit ADD COLUMN scan_exception jsonb;
