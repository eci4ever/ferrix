CREATE TABLE github_preview_policies (
 application_id UUID PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
 enabled BOOLEAN NOT NULL DEFAULT false,
 configured_by UUID REFERENCES auth_users(id) ON DELETE SET NULL,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE github_previews (
 id UUID PRIMARY KEY,
 template_id UUID NOT NULL REFERENCES github_preview_policies(application_id) ON DELETE CASCADE,
 pull_request BIGINT NOT NULL CHECK(pull_request BETWEEN 1 AND 2147483647),
 head_sha TEXT NOT NULL CHECK(head_sha ~ '^[0-9a-f]{40}$'),
 title TEXT NOT NULL,
 sender TEXT,
 service_id UUID REFERENCES applications(id) ON DELETE SET NULL,
 environment_id UUID REFERENCES environments(id) ON DELETE SET NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','closing','closed','error')),
 message TEXT NOT NULL DEFAULT 'Waiting for deployment.',
 received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(template_id,pull_request)
);
CREATE INDEX github_previews_pending ON github_previews(updated_at) WHERE status IN ('pending','closing');
