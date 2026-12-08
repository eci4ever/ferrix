-- Preserve exact lifecycle-to-deployment association. Do not guess links for historical events.
ALTER TABLE auth_audit ADD COLUMN deployment_id UUID REFERENCES deployments(id) ON DELETE SET NULL;
CREATE INDEX auth_audit_deployment_idx ON auth_audit(deployment_id) WHERE deployment_id IS NOT NULL;
CREATE OR REPLACE FUNCTION ferrix_deployment_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE org UUID;
BEGIN
 IF TG_OP='UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
 IF NEW.status NOT IN ('queued','succeeded','failed') THEN RETURN NEW; END IF;
 SELECT p.organization_id INTO org FROM applications a JOIN environments e ON e.id=a.environment_id
 JOIN projects p ON p.id=e.project_id WHERE a.id=NEW.application_id;
 IF org IS NOT NULL THEN
  INSERT INTO auth_audit(id,user_id,organization_id,action,target_id,outcome,actor_name,deployment_id)
  VALUES(gen_random_uuid(),NEW.requested_by,org,'deployment.'||NEW.status,NEW.application_id,
   CASE WHEN NEW.status='failed' THEN 'failed' ELSE 'succeeded' END,NEW.requested_by_name,NEW.id);
 END IF;
 RETURN NEW;
END $$;
