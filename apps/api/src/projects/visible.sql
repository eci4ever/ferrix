-- Bind organization, optional API key project, user, and project limit (NULL for Home).
-- Apply the limit only after filtering access. Keep projects with no services.
WITH actor AS MATERIALIZED (
    -- Resolve live membership once per request, including bans. A service-only
    -- grant exposes its parent project but must not expose sibling services.
    SELECT m.role IN ('owner','admin') OR NOT o.restrict_member_resources AS all_projects
    FROM auth_members m JOIN auth_organizations o ON o.id=m.organization_id
    JOIN auth_users u ON u.id=m.user_id
    WHERE m.organization_id=$1 AND m.user_id=$3
      AND NOT auth_user_banned(u.banned,u.ban_expires_at)
), granted_services AS MATERIALIZED (
    SELECT a.id, e.project_id FROM service_assignments g
    JOIN applications a ON a.id=g.service_id JOIN environments e ON e.id=a.environment_id
    WHERE g.organization_id=$1 AND g.user_id=$3
), org_projects AS MATERIALIZED (
    SELECT p.id, p.created_at, (actor.all_projects OR g.project_id IS NOT NULL) AS all_services
    FROM projects p CROSS JOIN actor
    LEFT JOIN project_assignments g ON g.project_id=p.id AND g.organization_id=$1 AND g.user_id=$3
    WHERE p.organization_id=$1 AND ($2::UUID IS NULL OR p.id=$2)
      AND (actor.all_projects OR g.project_id IS NOT NULL OR p.id IN (SELECT project_id FROM granted_services))
    ORDER BY p.created_at DESC, p.id DESC
    LIMIT $4::bigint
), org_services AS MATERIALIZED (
    SELECT a.id, a.name, a.service_kind, e.project_id
    FROM applications a JOIN environments e ON e.id = a.environment_id
    JOIN org_projects p ON p.id = e.project_id
    WHERE a.service_kind IN ('application','database')
      AND (p.all_services OR a.id IN (SELECT id FROM granted_services))
)
