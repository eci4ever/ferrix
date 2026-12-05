CREATE TABLE service_schedules (
 application_id UUID PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
 enabled BOOLEAN NOT NULL DEFAULT false,
 start_cron TEXT NOT NULL DEFAULT '0 8 * * 1-5',
 stop_cron TEXT NOT NULL DEFAULT '0 18 * * 1-5',
 timezone TEXT NOT NULL DEFAULT 'UTC',
 configured_by UUID REFERENCES auth_users(id) ON DELETE SET NULL,
 next_start_at TIMESTAMPTZ,
 next_stop_at TIMESTAMPTZ,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE service_schedule_runs (
 id UUID PRIMARY KEY,
 application_id UUID NOT NULL REFERENCES service_schedules(application_id) ON DELETE CASCADE,
 operation TEXT NOT NULL CHECK(operation IN ('start','stop')),
 scheduled_at TIMESTAMPTZ NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','succeeded','failed','skipped')),
 attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 message TEXT,
 finished_at TIMESTAMPTZ,
 UNIQUE(application_id,operation,scheduled_at)
);
CREATE INDEX service_schedule_runs_due ON service_schedule_runs(next_attempt_at) WHERE status IN ('queued','running');
CREATE TABLE notification_webhooks (
 organization_id UUID PRIMARY KEY REFERENCES auth_organizations(id) ON DELETE CASCADE,
 enabled BOOLEAN NOT NULL DEFAULT false,
 configured_by UUID REFERENCES auth_users(id) ON DELETE SET NULL,
 config_cipher BYTEA NOT NULL,
 revision UUID NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE notification_deliveries (
 id UUID PRIMARY KEY,
 notification_id UUID NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
 organization_id UUID NOT NULL REFERENCES notification_webhooks(organization_id) ON DELETE CASCADE,
 revision UUID NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
 attempts INTEGER NOT NULL DEFAULT 0,
 next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 message TEXT,
 finished_at TIMESTAMPTZ,
 UNIQUE(notification_id,revision)
);
CREATE INDEX notification_deliveries_due ON notification_deliveries(next_attempt_at) WHERE status IN ('queued','running');
CREATE FUNCTION ferrix_queue_notification_webhook() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO notification_deliveries(id,notification_id,organization_id,revision)
 SELECT gen_random_uuid(),NEW.id,NEW.organization_id,w.revision FROM notification_webhooks w WHERE w.organization_id=NEW.organization_id AND w.enabled;
 RETURN NEW;
END $$;
CREATE TRIGGER queue_notification_webhook AFTER INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION ferrix_queue_notification_webhook();
CREATE TABLE platform_disk_alert (
 singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK(singleton),
 level TEXT NOT NULL DEFAULT 'normal' CHECK(level IN ('normal','warning','critical','unknown')),
 usage_percent DOUBLE PRECISION,
 observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 high_since TIMESTAMPTZ,
 message TEXT NOT NULL DEFAULT 'Waiting for a disk sample.'
);
INSERT INTO platform_disk_alert(singleton) VALUES(true);
