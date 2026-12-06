CREATE TABLE container_jobs (
 id UUID PRIMARY KEY,
 application_id UUID NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
 cron TEXT NOT NULL,
 timezone TEXT NOT NULL,
 enabled BOOLEAN NOT NULL DEFAULT false,
 config_cipher BYTEA NOT NULL,
 revision UUID NOT NULL,
 configured_by UUID REFERENCES auth_users(id) ON DELETE SET NULL,
 next_run_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(id,application_id)
);
CREATE INDEX container_jobs_due ON container_jobs(next_run_at) WHERE enabled;
CREATE TABLE container_job_runs (
 id UUID PRIMARY KEY,
 job_id UUID NOT NULL,
 application_id UUID NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
 revision UUID NOT NULL,
 config_cipher BYTEA NOT NULL,
 trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('cron','manual')),
 scheduled_at TIMESTAMPTZ NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','succeeded','failed','timed_out','skipped')),
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 4),
 next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 started_at TIMESTAMPTZ,
 finished_at TIMESTAMPTZ,
 exec_id TEXT,
 container_id TEXT,
 output_cipher BYTEA,
 exit_code BIGINT,
 message TEXT,
 UNIQUE(job_id,scheduled_at),
 FOREIGN KEY(job_id,application_id) REFERENCES container_jobs(id,application_id) ON DELETE CASCADE
);
CREATE INDEX container_job_runs_pending ON container_job_runs(next_attempt_at) WHERE status IN ('queued','running');
CREATE UNIQUE INDEX container_job_runs_one_active_service ON container_job_runs(application_id) WHERE status='running';
CREATE INDEX container_job_runs_history ON container_job_runs(application_id,scheduled_at DESC);
