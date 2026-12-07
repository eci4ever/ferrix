CREATE TABLE container_registries (
    id UUID PRIMARY KEY,
    organization_id UUID NOT NULL REFERENCES auth_organizations(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    server TEXT NOT NULL,
    credential_cipher BYTEA NOT NULL,
    revision UUID NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (organization_id, name)
);
ALTER TABLE applications ADD COLUMN registry_id UUID REFERENCES container_registries(id) ON DELETE SET NULL;
ALTER TABLE deployments ADD COLUMN registry_id UUID REFERENCES container_registries(id) ON DELETE SET NULL;
CREATE INDEX applications_registry ON applications(registry_id) WHERE registry_id IS NOT NULL;
CREATE INDEX deployments_registry ON deployments(registry_id) WHERE registry_id IS NOT NULL;
