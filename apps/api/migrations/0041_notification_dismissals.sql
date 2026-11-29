-- Inbox dismissal is personal; shared organization events remain intact.
CREATE TABLE notification_dismissals (
 notification_id UUID NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
 dismissed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(notification_id,user_id)
);
CREATE INDEX notification_dismissals_user_idx ON notification_dismissals(user_id);
