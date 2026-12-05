CREATE TABLE github_app_connections (
 id UUID PRIMARY KEY,
 organization_id UUID NOT NULL REFERENCES auth_organizations(id) ON DELETE CASCADE,
 app_id BIGINT NOT NULL UNIQUE CHECK(app_id>0),
 slug TEXT NOT NULL,
 installation_id BIGINT UNIQUE,
 account_login TEXT,
 credentials_cipher BYTEA NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE application_git_sources ADD COLUMN connection_id UUID REFERENCES github_app_connections(id) ON DELETE SET NULL;
CREATE INDEX application_git_sources_connection ON application_git_sources(connection_id) WHERE connection_id IS NOT NULL;
CREATE TABLE github_app_flows (
 state_hash TEXT PRIMARY KEY,
 session_id UUID NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 organization_id UUID NOT NULL REFERENCES auth_organizations(id) ON DELETE CASCADE,
 application_id UUID NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
 connection_id UUID NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('manifest','install')),
 expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '15 minutes'
);
CREATE INDEX github_app_flows_expiry ON github_app_flows(expires_at);
CREATE TABLE github_app_lifecycle_deliveries (
 connection_id UUID NOT NULL REFERENCES github_app_connections(id) ON DELETE CASCADE,
 delivery_id UUID NOT NULL,
 received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(connection_id,delivery_id)
);
