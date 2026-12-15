ALTER TABLE auth_organizations
    ADD COLUMN scan_policy text NOT NULL DEFAULT 'recommended'
    CHECK (scan_policy IN ('strict', 'recommended', 'critical_only'));
