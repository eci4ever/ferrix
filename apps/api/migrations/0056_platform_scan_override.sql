-- Persist the authorization scope. An organization approval must never inherit
-- platform privileges, even if the approving user has both roles.
ALTER TABLE deployments ADD COLUMN platform_scan_organization_id uuid
    CHECK (platform_scan_organization_id IS NULL OR scan_override_of IS NOT NULL);
