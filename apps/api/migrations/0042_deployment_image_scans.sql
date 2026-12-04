ALTER TABLE deployments
 ADD COLUMN scan_status TEXT NOT NULL DEFAULT 'not_scanned' CHECK (scan_status IN ('not_scanned','pending','running','passed','blocked','error')),
 ADD COLUMN scan_summary JSONB,
 ADD COLUMN scan_report JSONB CHECK (scan_report IS NULL OR octet_length(scan_report::text) <= 1048576),
 ADD COLUMN scan_error TEXT CHECK (scan_error IS NULL OR octet_length(scan_error) <= 512),
 ADD COLUMN scan_started_at TIMESTAMPTZ,
 ADD COLUMN scan_finished_at TIMESTAMPTZ;
ALTER TABLE deployments ALTER COLUMN scan_status SET DEFAULT 'pending';
