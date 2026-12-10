export type JobConfig = { name: string; command: string; cron: string; timezone: string; enabled: boolean; timeout_seconds: number; max_retries: number }
export type JobMetadata = { id: string; revision: string; next_run_at: string | null; config: Omit<JobConfig, 'command'> }
export type JobDetail = Omit<JobMetadata, 'config'> & { config: JobConfig }
export type JobRun = { id: string; job_id: string; name: string; status: string; attempts: number; scheduled_at: string; next_attempt_at: string; exit_code: number | null; message: string | null; trigger_kind: string }
export type JobsMetadata = { jobs: JobMetadata[]; runs: JobRun[] }
function pick<T extends object>(value: T, keys: readonly (keyof T)[]): T {
  return Object.fromEntries(keys.filter(key => key in value).map(key => [key, value[key]])) as T
}
// The list endpoint includes decrypted commands. Strip them before Query sees a
// result; never cache an edit payload or an output/action response.
export function jobsMetadata(value: JobsMetadata): JobsMetadata {
  return {
    jobs: (value.jobs ?? []).map(job => ({ ...pick(job, ['id', 'revision', 'next_run_at']), config: pick(job.config, ['name', 'cron', 'timezone', 'enabled', 'timeout_seconds', 'max_retries']) })),
    runs: (value.runs ?? []).map(run => pick(run, ['id', 'job_id', 'name', 'status', 'attempts', 'scheduled_at', 'next_attempt_at', 'exit_code', 'message', 'trigger_kind'])),
  }
}
