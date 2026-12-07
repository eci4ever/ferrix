# Container scheduled jobs

Organization owners/admins can open **Service → Schedule → Jobs** for an Application
or Database. The existing **Start / Stop** tab remains separate. Create up to ten
jobs per service with a name, foreground shell command, five-field cron expression,
IANA timezone, a 1–300 second timeout, and zero to three retries. Cron is paused by
default. **Run now** confirms and queues one saved command, even when cron is paused.

The image must contain `/bin/sh` and **GNU coreutils `timeout`**. Alpine's BusyBox
`timeout` alone is not supported: install coreutils in the image when needed. Images
without these tools fail before executing the command. Ferrix uses the container's
existing user, environment and working directory, with no privileged exec, host shell,
extra mounts or host commands. Commands must run in the foreground; do not launch
daemons, detach children, override timeout, or deliberately escape process groups.
GNU timeout sends TERM at the configured limit and KILL after a further five seconds.
The timeout continues independently when the Ferrix API disconnects or restarts.

## Scheduling and retry behavior

Discovery runs every five seconds and uses timezone-aware cron, including DST. This
is a best-effort operations queue, not a real-time scheduler. Commands share the
lifecycle worker lock with deployments/backups; a busy host can delay execution.
Queued occurrences older than ten minutes are skipped, and downtime never causes a
backlog of every missed minute. A later occurrence of an already-pending job is
recorded as skipped. Only one command can run per service. Run now rejects a service
that already has queued/running command work. Jobs never start stopped services.

A confirmed nonzero command exit or timeout can retry after one minute, up to the
configured count (at most four total attempts). Zero retries is the default. Retries
can repeat partial writes: use them only for commands safe to run again. Invalid
runtime prerequisites, missing deployment, revoked permissions and uncertain starts
are not automatically replayed. Every attempt rechecks the job owner's live
organization manager role and ban state, the current job revision, active container
ownership, pending deployments, restore/backup state and project maintenance.

Saving/pausing a job invalidates queued attempts; a running command keeps its saved
snapshot and finishes without retries under the new revision. A running job cannot
be deleted. Delete removes the job and its history; service removal also cascades
these records. Cloning/project restore does not copy job policies. Offline platform
recovery restores records but disables cron and marks queued/running jobs skipped.

## History, recovery and permissions

History lists the latest 50 occurrences per service: trigger, scheduled/start/finish
times, status, attempts and exit code. Retention is at most 30 days and 500 completed
occurrences per job (pruned in batches). **View output** returns escaped plain text
from the latest attempt, capped at 8 KiB; earlier attempt output is replaced. Do not
put secrets in command strings or print them. Commands/snapshots and output are
encrypted with the installation auth key and resource-bound authenticated contexts.
Keep `FERRIX_AUTH_KEY` backed up. Audit events record actions and the service target,
without commands, output or credentials.

Owner/admin browser sessions alone can list, create, edit, queue, delete and inspect
jobs. An assigned developer/viewer, an organization member, a platform admin who is
only a member of the active organization, or another organization's manager cannot
use these endpoints. API keys are not supported in this first version. Changing a
job also records the new configuring manager, who authorizes future executions.

Ferrix persists the exact Docker exec ID before starting. After interrupted
observation it checks that exec rather than launching a second command. Confirmed
exits are recorded; incomplete output can be lost. While Docker cannot confirm the
result, the run remains running and blocks conflicting lifecycle changes. Check
Docker connectivity and the job's container on the host. If necessary, stop that
specific container on the host; once Docker confirms it stopped/was removed, Ferrix
records failure without replaying the command. No exactly-once guarantee is made.

Deploy, rollback, runtime controls, deletion, terminal opening, service/project
backups and updates must not interrupt running jobs. New command execution observes
the updater drain. Shutdown cancels observation while the container-side timeout
continues; the next API process recovers the recorded exec.

## API and local validation

Under `/api/v1/services/{service}`:

- `GET /jobs`: job settings and latest history, manager-only, `no-store`.
- `POST /jobs`: create settings (`revision: null`).
- `PUT /jobs/{job}`: update settings with the current UUID revision.
- `DELETE /jobs/{job}`: remove with `{ "revision": "..." }`.
- `POST /jobs/{job}/run`: confirm/queue the saved revision.
- `GET /jobs/runs/{run}`: latest attempt output.

Unsafe requests require the normal exact Origin. Conflicts return 409; invalid
cron/timezone/bounds return 422. Each mutation rechecks service organization access.

Run against this macOS user's own PostgreSQL/Docker; tests use disposable schemas
and a labeled, network-isolated Debian fixture container and remove them afterward:

```sh
cargo test -p ferrix-api --lib container_jobs -- --include-ignored
```

Set `FERRIX_TEST_DATABASE_URL` and the user's `DOCKER_HOST` first. Frontend regressions
are in `apps/web/e2e/container-jobs.spec.ts` and cover CRUD, confirmation, escaped
output, refresh, mobile layout and hidden member controls without executing commands.
