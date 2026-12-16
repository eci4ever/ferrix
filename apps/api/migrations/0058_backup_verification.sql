ALTER TABLE database_jobs
 ADD COLUMN verification_status text NOT NULL DEFAULT 'unchecked'
 CHECK (verification_status IN ('unchecked','queued','running','verified','mismatch','error')),
 ADD COLUMN verification_user uuid REFERENCES auth_users(id) ON DELETE SET NULL,
 ADD COLUMN verification_org uuid REFERENCES auth_organizations(id) ON DELETE SET NULL,
 ADD COLUMN verification_requested_at timestamptz,
 ADD COLUMN verification_finished_at timestamptz;
CREATE INDEX backup_verification_queue ON database_jobs(verification_requested_at)
 WHERE verification_status IN ('queued','running');
