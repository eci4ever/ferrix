ALTER TABLE platform_settings DROP CONSTRAINT platform_settings_section_check;
ALTER TABLE platform_settings ADD CONSTRAINT platform_settings_section_check CHECK (section IN ('timezone','email','social','ingress','ai'));
CREATE TABLE ai_analyses (
 id UUID PRIMARY KEY,
 organization_id UUID NOT NULL REFERENCES auth_organizations(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 application_id UUID NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
 deployment_id UUID REFERENCES deployments(id) ON DELETE SET NULL,
 context_kind TEXT NOT NULL CHECK (context_kind IN ('runtime','deployment')),
 content_cipher BYTEA NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ai_analyses_history ON ai_analyses(organization_id,user_id,created_at DESC,id DESC);
