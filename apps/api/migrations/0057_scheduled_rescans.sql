ALTER TABLE auth_organizations
 ADD COLUMN rescan_days smallint NOT NULL DEFAULT 0 CHECK (rescan_days IN (0,1,7)),
 ADD COLUMN rescan_next_at timestamptz,
 ADD CHECK ((rescan_days=0) = (rescan_next_at IS NULL));
CREATE INDEX rescan_due ON auth_organizations(rescan_next_at) WHERE rescan_next_at IS NOT NULL;

CREATE TABLE image_rescans (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES auth_organizations(id) ON DELETE CASCADE,
 application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
 deployment_id uuid NOT NULL REFERENCES deployments(id) ON DELETE CASCADE,
 image_id text NOT NULL CHECK (image_id ~ '^sha256:[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 scan_started_at timestamptz,
 scan_finished_at timestamptz,
 scan_status text NOT NULL DEFAULT 'queued' CHECK (scan_status IN ('queued','running','passed','attention','error','skipped')),
 scan_summary jsonb,
 scan_report jsonb
);
CREATE UNIQUE INDEX rescan_pending ON image_rescans(application_id) WHERE scan_finished_at IS NULL;
CREATE INDEX rescan_queue ON image_rescans(scan_status,created_at,id) WHERE scan_status IN ('queued','running');
CREATE INDEX rescan_latest ON image_rescans(deployment_id,scan_finished_at DESC);
CREATE INDEX rescan_history ON image_rescans(application_id,created_at DESC);

ALTER TABLE notifications ALTER COLUMN project_id DROP NOT NULL,
 ADD COLUMN scan_grant_id uuid UNIQUE REFERENCES scan_allowlist(id) ON DELETE CASCADE,
 ADD CHECK ((project_id IS NOT NULL AND scan_grant_id IS NULL) OR
  (project_id IS NULL AND service_id IS NULL AND scan_grant_id IS NOT NULL AND kind='scan_exception_expiring'));
DROP TRIGGER queue_notification_webhook ON notifications;
CREATE TRIGGER queue_notification_webhook AFTER INSERT ON notifications FOR EACH ROW
 WHEN (NEW.scan_grant_id IS NULL) EXECUTE FUNCTION ferrix_queue_notification_webhook();

CREATE FUNCTION ferrix_notification_visible(actor uuid, n notifications) RETURNS boolean
LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN n.scan_grant_id IS NOT NULL THEN EXISTS (
  SELECT 1 FROM auth_members m WHERE m.user_id=actor AND m.organization_id=n.organization_id AND m.role IN ('owner','admin'))
 WHEN n.service_id IS NOT NULL THEN ferrix_service_permission(actor,n.organization_id,n.service_id) IS NOT NULL
 ELSE ferrix_project_permission(actor,n.organization_id,n.project_id) IS NOT NULL END
$$;
