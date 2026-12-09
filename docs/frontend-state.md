# Frontend state management

Ferrix uses TanStack Query for Home summaries, project listings, Activity, Users and Organization management. TanStack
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
Registry credentials and resource-access editors retain their existing workflows.

`management-query.spec.ts` adds cache reuse, Refresh loading/error recovery,
organization/user isolation, permission gating and saved-write regression cases.

Debounced management lists observe the selected key immediately and delay only
the cancellable read. Refresh therefore waits for that selected filter even
inside the 250 ms debounce window. Changing filters or suspending a scope aborts
the timer before it can issue an obsolete request; fresh cache hits render
without waiting for a timer.
