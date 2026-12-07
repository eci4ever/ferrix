ALTER TABLE projects ADD COLUMN shared_env_cipher BYTEA;
ALTER TABLE projects ADD COLUMN shared_env_revision UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE environments ADD COLUMN shared_env_cipher BYTEA;
ALTER TABLE environments ADD COLUMN shared_env_revision UUID NOT NULL DEFAULT gen_random_uuid();
-- Keep the editable template separate from the immutable runtime snapshot.
ALTER TABLE deployments ADD COLUMN resolved_env_cipher BYTEA;
ALTER TABLE deployments ADD COLUMN shared_project_revision UUID;
ALTER TABLE deployments ADD COLUMN shared_environment_revision UUID;
