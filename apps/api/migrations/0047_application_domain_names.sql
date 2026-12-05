-- Labels are installation-wide, stable across rename/move/redeploy, and never derived on reads.
CREATE TABLE automatic_domain_reservations (
 label TEXT PRIMARY KEY CHECK (label ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$')
);
INSERT INTO automatic_domain_reservations(label)
 SELECT unnest(ARRAY['ferrix','ssh','www','mail','smtp','imap','pop','pop3','ftp','sftp',
 'api','admin','adminer','dashboard','auth','login','register','signup','status','health',
 'proxy','caddy','localhost','ns1','ns2','autoconfig','autodiscover','webmail','cpanel',
 'dokploy','ferrix-ssh','nexus-ssh']);
ALTER TABLE applications ADD COLUMN automatic_domain_label TEXT UNIQUE
 CHECK (automatic_domain_label ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$');
CREATE FUNCTION ferrix_allocate_domain_label() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE base TEXT; candidate TEXT; attempt INTEGER := 0;
BEGIN
 IF NEW.service_kind <> 'application' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND OLD.automatic_domain_label IS NOT NULL THEN
  NEW.automatic_domain_label := OLD.automatic_domain_label;
  RETURN NEW;
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(current_database() || ':' || current_schema() || ':ferrix-domain-labels',0));
 base := trim(both '-' from left(regexp_replace(lower(NEW.name COLLATE "C"),'[^a-z0-9]+','-','g'),45));
 IF base='' THEN base := 'application'; END IF;
 candidate := base;
 LOOP
  EXIT WHEN candidate !~ '^app-[a-f0-9]{32}$'
   AND NOT EXISTS(SELECT 1 FROM automatic_domain_reservations WHERE label=candidate)
   AND NOT EXISTS(SELECT 1 FROM applications WHERE automatic_domain_label=candidate AND id<>NEW.id)
   -- Include pending custom claims: issuing an automatic name must never claim their host.
   AND NOT EXISTS(SELECT 1 FROM application_domains WHERE split_part(hostname,'.',1)=candidate);
  attempt := attempt+1;
  candidate := base || '-' || left(md5(NEW.id::text || ':' || attempt::text),6);
 END LOOP;
 NEW.automatic_domain_label := candidate;
 RETURN NEW;
END $$;
CREATE TRIGGER ferrix_application_domain_label
 BEFORE INSERT OR UPDATE OF automatic_domain_label,service_kind ON applications
 FOR EACH ROW EXECUTE FUNCTION ferrix_allocate_domain_label();
-- Existing applications are allocated at startup after operator reservations are loaded.
