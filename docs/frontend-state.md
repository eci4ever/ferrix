# Frontend state management

Ferrix uses TanStack Query for Home summaries, project listings, Activity, Users, Organization management, project/service details, Docker, Monitoring, AI, Profile, Security, Platform Settings, API Keys, container registry metadata, Source and GitHub App selectors, lifecycle schedules, PR previews, notification webhook metadata, resource-access editors, Scheduled Jobs/history metadata, PHP template catalog/status/creation choices, service transfer destinations, service metrics, retained service history metadata, backup summaries and service/logical backup policies. TanStack
Router owns navigation, URL filters/pagination and session validation. Other
pages retain their existing loaders/effects during the incremental migration.

## Cache boundaries

Every authenticated user/session/organization/role combination receives a separate
memory-only QueryClient. Keys include that entire scope followed by the resource
name. Home and Projects share their `projects` query. Authentication session payloads,
passwords, provider secrets and API key values are not placed in this cache; only
non-credential scope IDs and roles identify its keys.
Nothing is persisted to localStorage or another browser storage mechanism.

The shell clears/cancels the prior client on an actual scope change, including
loss of authentication and departure to a public page. Cleanup is tied to scope
changes rather than React StrictMode effect replay. Sign-out and organization
switch additionally suspend and clear the current client before the write. The
old page is hidden while that transition is pending. Failed writes revalidate the
session before restoring queries. Generation and AbortSignal checks prevent late
responses from repopulating a suspended cache, even if transport ignores abort.

Window focus revalidates Router session data. Query's independent focus/reconnect
refetch is disabled so it does not race that authentication check. The backend
continues enforcing permissions on every API request; cached data grants no access.

## Freshness, writes and refresh

- Data is fresh for 30 seconds; inactive queries are garbage-collected after five
  minutes. Query and mutation retries are disabled. Reads retain a ten-second
  timeout and consume Query's cancellation signal.
- Successful API writes mark scoped query data stale, including writes from legacy
  pages. They do not fetch inactive pages. Project create/delete explicitly await
  invalidation/refetch of active queries. A refresh failure after a successful
  creation reports that the project was created and never retries the POST.
- Refresh workspace retains the legacy refresh counter and Router invalidation.
  It revalidates authentication first, then awaits the active current-scope queries.
  Query failures are displayed and stop the loading indicator. Filters and local
  forms remain local state rather than being duplicated in Query.

Run `npm run test:state` in `apps/web` for deterministic cache regression tests.
`workspace-query.spec.ts` covers UI cache reuse, refresh loading/failures,
organization switches, user/session changes, logout and mutations with mocked
HTTP responses. Existing Home, Projects deletion and other workspace tests cover
compatibility. The state unit tests also run in the existing release CI workflow;
no new PR-triggered CI is added.

## Activity

Activity (including Organization Detail) caches each filter/page query separately
within the authenticated scope. Search/filter changes debounce for 250 ms; old
filter rows are hidden while switching parameters. No previous-page placeholder
data crosses filter or organization boundaries. Fresh filters can be revisited
without a duplicate read. Refresh workspace awaits the active Activity query;
Retry activity explicitly refetches failed reads. URL state continues to own
search, filters and pagination. Only audit display metadata enters this cache.

## Users and organizations

Users list/detail, current organization profile, members, invitation history,
ownership candidates, organization limits and platform organization list/detail
now use the same authenticated cache. List parameters (including target
organization paths) form part of each key. Search settles for 250 ms and hides
rows from the preceding filter while changing parameters. Only opted-in
`PagedTable queryCache` consumers migrate; other paged lists retain their legacy
read effects. Disabled permission-gated reads do not issue requests.

Permission decisions continue to use the live Router identity. Session, user,
organization and role changes replace the client and remount its consumers.
Invitation/reset tokens remain local component state and never enter Query.
User detail contains display-only session metadata, not authentication tokens.
Organization editors retain their local drafts when unchanged responses refresh.
Successful management writes await session revalidation and active query
invalidation; failed reads after a saved write report the refresh failure without
retrying the POST. Inactive query entries are marked stale for the next visit.
Registry credentials remain local; registry metadata queries are described below.
Resource-access editors use the guarded metadata workflows described below.

`management-query.spec.ts` adds cache reuse, Refresh loading/error recovery,
organization/user isolation, permission gating and saved-write regression cases.

Debounced management lists observe the selected key immediately and delay only
the cancellable read. Refresh therefore waits for that selected filter even
inside the 250 ms debounce window. Changing filters or suspending a scope aborts
the timer before it can issue an obsolete request; fresh cache hits render
without waiting for a timer.

## Project and service detail

Project environment lists and environment service lists use scoped keys containing
project/environment IDs. Runtime snapshots poll through Query every five seconds
for lists and three seconds for service detail; metadata detail polls every three
seconds. Polling pauses in hidden tabs. URL filters and selected environments stay
in Router; forms, secret configuration and environment values stay local.

Service resource permissions are checked on entry (even with warm cached data)
and every five seconds for non-managers. Privileged controls wait for the fresh
entry check. A permission change remounts the editor to discard local secrets;
401/403/404 metadata errors hide the service. Transient metadata failures retain
an existing configuration draft. The API remains authoritative for every action.
The route also verifies that the service belongs to the requested project.

Deployment history/output remains volatile component state with a three-second
poll. Mounted volatile readers register with the workspace refresh coordinator:
Refresh awaits both active queries and these reads, including an in-flight poll,
without adding output to Query. Readers unregister/abort on unmount and are
removed when the scope is suspended. Secret editors, logs, terminal, metrics and
other nested operational panels retain their existing workflows in this phase.

Create/delete/configure/control/deploy/rollback writes invalidate active metadata
and lists. A saved write followed by a failed read reports the saved outcome and
does not repeat the write. Tests: `project-service-query.spec.ts`, the opt-in
`project-service-query-live.spec.ts` (disposable Services UI runner), and the cache
unit tests including volatile-reader refresh waiting/cleanup.

## Docker and Monitoring

Docker inventory uses a separate scoped key for each tab, including Swarm. Only
mounted tabs read; fresh inventory is reused on return. Table search, filters,
pagination and the selected tabs remain URL state. Manual Refresh refetches its
tab; workspace Refresh awaits all active scoped reads. Successful Swarm scale or
restart invalidates inventory without repeating the write if the follow-up read
fails. Swarm logs remain volatile dialog state, outside Query.

Host snapshots poll every five seconds through Query, pausing in hidden tabs.
Monitoring targets, retained history and opt-in telemetry settings use the same
user/session/organization/role boundary. History keys include target and selected
range; relative bounds are calculated at request time so Refresh advances the
window without generating timestamp-based cache keys. History rechecks access on
entry and hides cached readings while that read is pending. Fixed bounds stay
fixed. Collapsed history and unopened settings do not issue reads. Settings drafts
remain local DOM state during refresh; successful saves await invalidation and
report saved-but-refresh-failed separately.

401/403/404 responses hide prior operational snapshots; transient host failures
retain explicitly marked previous readings. Access loss also closes Swarm action
and log dialogs. Existing policy is preserved: Docker inventory/actions/logs and
telemetry settings require platform admin; authenticated users can read host
monitoring and only their permitted organization service targets/history. The API
checks every request. No Docker environment values or log content enter Query.

`docker-monitoring-query.spec.ts` covers tab reuse, active-only awaited Refresh,
relative ranges, permission loss, drafts, saved-write failures and scope switches,
including an old in-flight response. Existing Docker/Swarm and role UI tests
remain part of regression validation.

## AI Assistant and History

Provider display status, accessible services, deployment selector metadata and
personal history pages use the authenticated scoped Query client. History keys
include the page; fresh pages can be revisited without a duplicate list read.
Services/provider status and selected service access are rechecked on entry.
Deployment responses contain logs, so the selector whitelists only ID, status and
creation time **before** Query stores data. Provider credentials are never read
by this page. History listings contain metadata only.

Questions, consent and decrypted questions/answers remain local component state.
Opening an analysis always performs a fresh permission-checked GET, including
reopening the same entry. Its volatile reader participates in workspace Refresh;
Refresh waits for both metadata and the open answer, hides the old answer while
checking access and never sends another analysis POST. Leaving the tab/context
or changing scope aborts/discards obsolete content. Refresh preserves the draft
question and selectors; a provider revision change clears its sharing consent.
Read failures block submission until revalidated. Backend resource permissions
remain authoritative, including direct log/deployment links and personal history.

Analysis submission is an explicit, non-retrying POST, outside Query mutation
storage. Success invalidates metadata and reports saved-but-refresh-failed
separately. Neither Refresh nor a failed follow-up read repeats the provider
request. In-flight responses cannot update a different user, organization or log
context. `ai-query.spec.ts` covers these boundaries with mocked HTTP responses;
`ai.spec.ts` retains provider/consent, read-only and link regressions. No paid
provider is used. `test:state` includes the deployment cache minimization test.

## Profile, Security and Platform Settings

Profile, session display metadata, MFA status/counts, organization security audit
and linked-account display metadata now use the same user/session/organization/
role client. Profile can reuse fresh data; sensitive security reads revalidate on
entry. Platform settings require the live platform-admin identity before any
protected read. General/email/social/AI tabs share one redacted settings query;
ingress, disk capacity, release metadata and updater status use separate keys.
Mounted diagnostic reads participate in Refresh and poll only while visible.
Update checks/install actions remain explicit POSTs, outside mutation storage.

All new snapshots whitelist display fields before cache insertion, including
nested provider and ingress objects. Passwords, authentication freshness, MFA
seeds/QR payloads/recovery codes, one-time OAuth authorization URLs, replacement API keys, SMTP
passwords and tunnel tokens never enter Query. Backup archives and recovery keys
remain volatile; late backup results are discarded after page/scope departure.
Secrets from enroll/link/backup actions are not mutation-cache results.

Unchanged responses preserve local form drafts, including replacement secrets.
Changed settings revisions remount editors and clear stale credentials. Scope or
permission loss removes the forms. Pristine Profile fields follow refreshed data;
dirty fields retain their edits. Successful profile/security/settings writes use
the shell refresh coordinator to revalidate identity, await active reads and
refresh the legacy clock. Saved-write/read-failure messages do not imply the POST
failed or repeat it. Secret inputs clear after successful settings writes even
when the subsequent read fails. Query errors block sensitive form actions until
revalidated, and the backend still requires recent identity verification.

`account-settings-query.spec.ts` covers cache reuse, drafts, delayed Refresh,
saved-write failures, scope/role changes, admin gating and diagnostic reads. The
cache metadata unit test injects credential fields and verifies they are not
stored. Existing Profile, Security/MFA, social, provider/ingress and release tests
remain part of validation; real MFA tests require the disposable Services UI
runner so development accounts are not changed.


## API keys and container registries

API key listings, allowed creation scopes, project choices and per-key usage now
use scoped queries. The usage key includes the selected API key ID; closed usage
dialogs do not fetch. Listing/usage reads revalidate on entry (`staleTime: 0`).
Workspace Refresh awaits mounted reads; Refresh API keys also refreshes open usage.
Read failures hide old key/usage rows and disable key creation. Missing permission
metadata defaults to no additional scopes. The backend still authorizes writes.

Organization registries and service registry bindings use sanitized metadata
queries. Registry options load only when the binding permits management; organization
management loads only for owners/admins. Refresh updates saved selections while
preserving an explicitly edited local selection. Binding access loss hides controls,
and scope changes discard open dialogs and credential drafts. Successful writes
invalidate active scoped reads. A failed follow-up read never repeats creation,
revocation, registry rotation or binding writes.

A field whitelist strips unexpected credential fields from key lists, usage,
registry options and nested bindings **before** Query stores responses. Registry
usernames/passwords stay in the form DOM. A newly generated API key stays only in
the one-time local dialog, including when its follow-up metadata read fails. Writes
use direct requests, outside Query's mutation cache. Tests:
`access-query.spec.ts`, `container-registries.spec.ts`,
`container-registries-live.spec.ts`, `api-keys.spec.ts`, and
`access-metadata.test.mjs`.

## Remaining migration audit

The main authenticated pages use Query. The remaining manual/effect readers are
listed below; decrypted values and streams intentionally stay outside Query:

| Area | Remaining readers | Boundary for a later migration |
| --- | --- | --- |
| Backups/databases | Project backups/recovery | Separate metadata from passwords, connection strings, archives and restore material |
| Configuration | Shared variables and service notes | Keep decrypted environment values and private notes outside shared cache |
| Shell/public | Notification inbox (disk warning is migrated), server clock, session validation, public social-provider status | Preserve shell authentication ordering; public queries cannot reuse authenticated cache |
| Streams/actions | Terminal, service/Swarm logs, uploads, downloads, backup export and OAuth actions | Remain volatile/direct; integrate eligible reads with the Refresh coordinator rather than caching secrets/output |

`useEffect` alone does not identify an unmigrated reader: many migrated forms use
it to synchronize local drafts or clear errors. Authentication stays in Router;
queries do not replace authoritative session validation.


## Source and GitHub App

Application Source uses a service-keyed metadata query, revalidated on entry and
polled every ten seconds while visible. Pristine configuration follows saved
metadata; manual repository/branch/build fields, tokens and unsaved App choices
stay local during Refresh. Transient errors retain drafts but disable writes;
401/403/404 source errors hide the editor. Viewer access issues no Source reads.
Source's `github_app_manage` flag gates manager-only App controls and its changes
remount the editor to discard local credential material.

GitHub App connections are checked before exposing cached management choices.
Repositories and branches have separate keys containing service ID, connection,
repository (for branches) and page. Changing the parent resets its dependent page
before issuing a request; revisiting a fresh page reuses its cache. Only mounted,
permission-enabled selectors read. Workspace Refresh and Refresh GitHub connections
refetch active metadata, preserving local drafts, and never repeat Connect,
Install, repository-test, webhook-secret or source-save POSTs. Selector failures
disable App source saves until the reads recover. Backend permission enforcement
remains authoritative.

Source and nested selector responses pass field whitelists before storage.
Manual token inputs, one-time webhook secrets, uploaded archive preview file
lists, repository-test output and OAuth URL/manifest responses remain outside
both Query and mutation caches. Saved upload previews use a scoped, cancellable
volatile reader that participates in workspace Refresh; access loss hides them.
Connect/Install responses cannot redirect after their scope or editor is gone.
The callback's connection ID stays in Router; OAuth state is never a query key.

Successful saves clear replacement tokens before refetch, and saved-but-read-failed
notices do not cause repeated writes. A webhook secret remains in its one-time
dialog if metadata refresh fails, until dismissed or permission/scope is lost.
Tests: `source-query.spec.ts`, `github-app.spec.ts`, the isolated PostgreSQL
`github-source.spec.ts`/`source-upload.spec.ts`, existing registry/service suites,
and `source-metadata.test.mjs`.

Source refresh permission changes: workspace Refresh waits for all sibling reads before deciding which failures remain relevant. A Source 403/404 is obsolete only when the same scoped service-access snapshot confirms that a member no longer has developer access. Other failures still propagate. This rule also covers the volatile upload preview reader; preview data and secrets remain outside Query cache. Viewers never see Source retry controls, and restoring access mounts a fresh editor.


## Operations and resource access

Lifecycle schedules, PR previews and organization notification webhook metadata
use path-specific scoped Query keys. Entry reads revalidate before rendering
cached privileged forms; 401/403/404 responses hide stale controls. Refresh
workspace awaits active panels and the shell disk warning; closed webhook and
assignment dialogs do not issue reads. Local Refresh buttons await their own
reads. Pristine forms adopt refreshed configuration, including checkbox and select
values. Editing marks the form dirty so subsequent refreshes preserve local cron,
preview and webhook URL/format drafts; saved forms reset after the follow-up read. Failed reads block writes.

The notification webhook snapshot whitelists endpoint host/configuration flags
and delivery metadata. Full webhook URLs and one-time signing secrets stay in
local form/action state, outside Query and mutation storage. Access denial hides
and clears the secret; closing or changing scope discards it. Late action results
are ignored after unmount or scope suspension. Disk warning and disk details
share the sanitized platform-disk-alert query.

Resource assignment keys contain the project/service path, and member choices
use a scoped display-only key. Opening the dialog rechecks both reads before
showing controls, even with a warm cache. Refresh updates saved grants while a
locally edited permission remains local. A removed selected member cannot be
submitted. Member visibility loads only after opening its editor, follows fresh
server data while pristine and preserves a dirty choice through Refresh. Role
loss removes both manager editors. Backend authorization remains authoritative.

Writes remain explicit requests without automatic retries. Successful writes
invalidate active scoped metadata; failed follow-up reads report the saved
outcome and do not repeat schedule, preview, webhook or assignment writes.
Tests: operations-query.spec.ts, operations-query-live.spec.ts (disposable
PostgreSQL/API), operations.spec.ts, resource-access.spec.ts and
operations-metadata.test.mjs. Scheduled Jobs commands/output and the remaining
backup material, environment values, private notes, streams and authentication
payloads are not migrated into the shared metadata cache by this batch.


## Scheduled Jobs and history

The mounted Jobs tab observes service-jobs metadata scoped by authenticated
user/session/organization/roles and service ID. Entry revalidation precedes
privileged controls; five-second Query polling pauses in hidden tabs. Workspace
Refresh awaits the jobs/history query once without the old refresh-counter fetch.
Run history keeps the latest 50 metadata rows returned by the API; table search
and pagination remain local presentation state. Denied reads hide old rows and
close editors/output; transient errors block writes until recovery.

The list API also returns decrypted commands. jobsMetadata strips command,
output, credentials and unknown nested fields before any result enters Query.
Editing performs a separate fresh volatile read and checks the selected revision.
An unchanged revision preserves the local command/form draft through Refresh;
a changed or removed job blocks stale saves until the editor is reopened. Saves,
queueing and deletion remain direct non-retrying requests; follow-up read failures
report the saved outcome without repeating the action. Command readers are
explicitly discarded before a successful save refresh to avoid rereading the
obsolete editor revision.

Command/output readers register with the workspace refresh coordinator and
reuse an in-flight read. Output is hidden while access is rechecked and every
opening performs a fresh read. Generation/AbortSignal/scope guards discard late
results after closing, switching services or changing user/organization. Editor
and output dialogs offer Refresh controls using the same cache coordinator.
401 revalidates authentication; 403/404 clear protected local values. Commands,
output and write/action results never enter Query or its mutation cache.

Tests: jobs-query.spec.ts, existing container-jobs.spec.ts, job-metadata.test.mjs
and jobs-query-live.spec.ts using disposable PostgreSQL. The live case creates,
edits, queues and deletes a paused job on an undeployed service, so the worker
records a skipped occurrence without executing a container command. The existing
opt-in Rust job execution tests cover actual Docker timeout/retry/output behavior.


## PHP templates and service transfers

PHP creation reads are lazy: the open wizard observes the built-in catalog,
member choices and MariaDB choices in its environment. Each read uses the scoped
client and a field whitelist before storage. Closed wizards do not fetch during
Refresh. Opening revalidates all choices before enabling creation; Refresh keeps
local name, student, database and resource-limit drafts. Missing or denied choices
block submission. Switching environments remounts the wizard and discards its old
draft. Service template status uses a service-keyed query, including a null result
for ordinary services. Entry revalidation precedes cached status/actions; denied
or failed reads hide status and provisioning controls. Only organization managers
see creation/provisioning and transfer actions; service readers retain existing
permission to read template display status.

Move/clone dialogs load a sanitized project environment list only while open.
Refresh workspace awaits that query; Refresh environments rechecks it directly.
Refresh preserves the local clone name and destination, but a removed destination
cannot be submitted. Reopening starts a new draft and revalidates access even
with warm cached choices. User/organization/role changes replace the client and
remove old forms. Late reads and action results cannot update a departed scope.

Creation, provisioning, deploy and transfer remain explicit non-retrying requests,
not Query mutations. Generated credentials, connection configuration, environment
values and action results never enter this cache. A completed create/provision/
deploy followed by failed metadata refresh reports the saved outcome without
repeating the action. Starter catalog file contents are built-in source templates,
not an application's uploaded/private source or generated environment.

Tests: `template-transfer-query.spec.ts`, `service-transfer.spec.ts`,
`template-metadata.test.mjs` and `template-transfer-query-live.spec.ts`. The live
suite uses the disposable PostgreSQL Services UI runner; it verifies catalog,
refresh, real clone and member denial without deploying or provisioning a database.
Project recovery, managed database workflows, shared secret editors, private
notes and shell/public readers
remain listed in the audit above for later work or deliberate volatile handling.


## Service telemetry

Service metrics use a service-keyed operational Query snapshot with five-second
polling while visible. Entry revalidation precedes warm cached readings;
transient failures retain explicitly marked prior readings and access denials
hide them. Service retained history is lazy, keyed by service and applied fixed
bounds. Only whitelisted chart inputs and event identifiers enter Query, including
inside sample.data; unknown fields, log messages and credentials are stripped.

Range and log-search drafts remain local. Applying a valid range (up to 31 days)
changes the history key and resets log pagination; invalid dates do not issue a
read. Log search and older pages do not refetch chart metadata or put private
search text into Query keys. Fixed bounds stay fixed during Refresh. Changing
metric only changes chart presentation.

Retained log messages remain volatile component state. Each opening rechecks the
permission-checked API; refresh hides prior output and awaits the current read,
including an in-flight search/page request. History metadata failures also hide
log presentation. Closing, changing range/search/page, navigating away or changing
user/organization aborts obsolete reads; generation and path checks discard late
results. Every log endpoint independently enforces live service access. No logs,
search text or action results enter Query/mutation storage. Workspace Refresh
awaits active metrics/history and the mounted volatile log reader, preserves local
drafts and never repeats writes. Existing viewer/developer read permissions stay
unchanged; API authorization remains authoritative.

Tests: service-telemetry-query.spec.ts, service-observability.spec.ts,
docker-monitoring-query.spec.ts, service-telemetry-metadata.test.mjs and the
disposable PostgreSQL service-telemetry-query-live.spec.ts. The live test uses an
undeployed service and verifies viewer assignment/revocation and Refresh without
creating a runtime container. Remaining readers are listed in the audit above.


## Backup summaries and policies

Physical service and logical-database backup summaries use path-specific scoped
queries, with ten-second polling while visible. Refresh workspace awaits their
active reads without an additional legacy refresh-counter fetch. Entry checks
precede warm metadata, and failed reads hide summary rows until retry succeeds.
Summary keys distinguish physical services from each logical database.

Service backup schedule/storage policies use a service-scoped query; logical
policies include both service and database IDs and load only while expanded.
Policy polling runs every thirty seconds while visible. Every entry revalidates
before rendering cached management forms. Denied reads remove forms and discard
replacement credentials. Transient read failures preserve dirty drafts and block
writes until revalidated; live Router role changes still remove manager controls.

Only whitelisted summary, schedule and redacted S3 display/configuration fields
enter Query, including nested objects. Passwords, access keys, secret keys, session
tokens, connection strings, archives, restore material and action results remain
outside Query and mutation storage. Replacement S3 inputs stay in the local form
DOM and clear immediately after a successful save, including failed follow-up
reads. Scope changes/unmount discard forms; late save/test results are ignored.

Pristine editors adopt refreshed configuration; dirty cron, timezone, storage,
checkbox and credential drafts survive refresh. Status timestamps/messages update
without remounting an unchanged configuration. Saving and Test connection remain
explicit non-retrying POSTs. Completed saves invalidate active metadata and report
saved-but-refresh-failed separately, never repeating the write. Logical policies
preserve their existing storage inheritance and manager-only backend permissions.

Tests: backup-query.spec.ts, backup-metadata.test.mjs and the disposable PostgreSQL
backup-query-live.spec.ts. The live UI test saves a disabled policy with dummy S3
credentials, checks redacted reads and member denial, and never connects to S3 or
runs a backup. The Rust backup-policy integration checks physical/logical schedule
authorization and retention in an isolated schema. Project backup
workflows, managed database/credential editors and shell/
public readers remain in the migration audit for later work or volatile handling.

## Deployment image scans

Scan dialogs use lazy scoped Query reads keyed by service, deployment and the
current scan status. Status changes fetch the updated report. Each opening waits
for fresh access validation before showing warm data; failed reads hide old
findings and offer Retry. Closing deactivates the read, and scope changes discard
the dialog with the rest of the workspace. Viewer/member access remains subject
to the service API; no management permission is newly granted.

Stable deployment-history cell renderers preserve an open dialog and its search
while runtime/history polling replaces rows. The header action group wraps on
narrow screens to keep Refresh reachable.

Refresh scan refetches the selected report without a write. Refresh workspace
includes an active scan query and leaves closed dialogs inactive. Findings search
and table pagination remain local. A nested allowlist accepts only display
summary counts, bounded findings and the sanitized API error/timestamps; registry
credentials, raw reports, environment and unknown fields never enter Query.

Tests: deployment-scan-query.spec.ts, service-security.spec.ts and
scan-metadata.test.mjs cover lazy reads, refresh, retry, access denial, warm
reentry, user/organization isolation, mobile layout and credential exclusion.

## Service domains

Domains use a service-path query in the authenticated user/session/organization/
role scope. Entry waits for a fresh read before showing warm metadata or manager
controls. Workspace Refresh awaits active metadata without repeating actions,
keeps an open add-domain draft/checkbox, and clears revealed TXT/tunnel values.
Failed reads hide the editor; Retry fetches metadata again. Scope or permission
changes discard old drafts and volatile output. Backend permissions are unchanged,
including restrictions on resource reads in restricted organizations.

Only whitelisted DNS/TLS status, routing and display metadata enter Query. TXT
ownership values are now revealed explicitly with Show TXT value; that read and
Review tunnel rule keep their results only in local state. Neither ownership
values nor rules/credentials/action responses enter Query or mutation storage.
Late read/write completions cannot populate a retired workspace. Refresh also
retires in-flight TXT/tunnel reads in the same workspace, preventing an older
response from revealing a value after Refresh has cleared it. Completed
mutations invalidate metadata; failed follow-up refreshes report saved-but-stale
separately and never repeat POST/DELETE. A read failure resets the editor rather
than preserving a potentially unauthorized form.

Tests: domain-query.spec.ts, domains.spec.ts and domain-metadata.test.mjs cover
Refresh, drafts, Retry, failed follow-up saves, warm access checks, live role
changes, user/org isolation, late volatile reads, DNS/check/removal/mobile flows
and nested cache exclusions. Backup histories/project recovery, managed database
metadata and eligible shell readers remain candidates in the audit above.

## Service backup and restore history

Physical database and application-volume backup lists use a lazy service-path
query with three-second visible polling. The authenticated cache scope includes
user, session, organization and roles. Warm entry validates a fresh read before
rendering history or management forms. Read failures remove stale history and
restore/policy forms; Retry performs only a read. Existing manager-only UI/API
permissions remain unchanged, including developer assignments in restricted orgs.

Only allowlisted job display metadata enter Query. Logical-database operations
are excluded from physical history. Config/environment/S3 snapshots, credentials,
connection strings, archives and backup/restore responses stay outside Query and
mutation storage. Backup/restore remain explicit, non-retrying requests; guarded
completions cannot repopulate a retired workspace. Accepted requests with failed
follow-up reads are reported separately and never replayed by Refresh or Retry.

Refresh awaits the active list and preserves local table search/page and a valid
restore-name draft. A backup removed by retention closes its restore editor;
queued/running jobs continue to block conflicting operations. Scope/role/access
changes discard prior drafts and controls. Application backups retain their
existing offline confirmation and create-new-stopped-service restore behavior.

Tests: backup-history-query.spec.ts, backup-query.spec.ts and
backup-metadata.test.mjs cover polling/Refresh, table state, drafts, retention,
Retry, failed follow-up reads, offline confirmation, scope/permission boundaries,
late actions and cache exclusions. backup-history-query-live.spec.ts exercises
empty history and manager/developer authorization against disposable PostgreSQL
without queuing operations. Run a selected disposable suite with, for example,
`python3 scripts/tests/services-ui.py e2e/backup-history-query-live.spec.ts`;
without arguments the runner retains its full-suite behavior.


## Managed databases and logical backup history

Managed MariaDB database records, application choices and logical backup history
use separate display-only queries in the authenticated user/session/organization/
role scope. Database/application lists poll every ten seconds and logical history
polls every three seconds while visible. Opening the Database tab revalidates all
three reads before displaying warm metadata or forms. Failed reads remove the
editor and stale drafts; Retry only reads metadata. Parent service permissions
and the manager-only database/backup APIs remain authoritative.

Refresh workspace awaits active reads, preserves a valid provisioning selection
and restore confirmation draft, and clears credential previews. Polling closes
restore dialogs when retention removes the selected backup or its database becomes
ineligible. Pending logical jobs block conflicting writes. Provision, backup,
restore, account changes and deletion remain explicit non-retrying requests.
Accepted writes with failed follow-up reads are reported separately; Refresh and
Retry never replay them. Late actions cannot update a retired workspace.

Only allowlisted database identifiers/status, application choices and logical job
display metadata enter Query. Physical jobs stay outside logical history.
Passwords, encrypted credential/config snapshots, connection previews, archives
and write responses remain outside Query and mutation storage. The application
connection reveal remains a volatile direct read; Refresh clears its output and
aborts obsolete reads. Delayed previews cannot reopen a dialog after Refresh.

Tests: managed-database-query.spec.ts, backup-history-query.spec.ts and
backup-metadata.test.mjs. managed-database-query-live.spec.ts verifies empty
metadata/history, Refresh and manager/developer authorization using disposable
PostgreSQL without provisioning a database or queuing a backup/restore.
