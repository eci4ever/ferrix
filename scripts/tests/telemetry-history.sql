-- Run with psql -X -v ON_ERROR_STOP=1 on a local development database.
-- Compare plans on the same synthetic rows. All relations are temporary.
BEGIN;
CREATE TEMP TABLE history_bench (
    id bigint, service_id uuid, collected_at timestamptz, data jsonb
);
INSERT INTO history_bench
SELECT i, CASE WHEN i % 50 <> 0 THEN md5((i % 50)::text)::uuid END,
       now() - i * interval '1 second',
       jsonb_build_object('cpu_cores_used', i % 10, 'memory_used_bytes', i, 'other', repeat('x', 220))
FROM generate_series(1, 100000) i;
CREATE INDEX sample_service_time ON history_bench(service_id, collected_at DESC, id DESC);
CREATE INDEX sample_time ON history_bench(collected_at);
ANALYZE history_bench;

-- Service, previous and current.
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT * FROM history_bench WHERE service_id IS NOT DISTINCT FROM md5('1')::uuid
AND collected_at BETWEEN now() - interval '7 days' AND now()
ORDER BY collected_at DESC, id DESC LIMIT 1001;

EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT * FROM history_bench WHERE service_id = md5('1')::uuid
AND collected_at BETWEEN now() - interval '7 days' AND now()
ORDER BY collected_at DESC, id DESC LIMIT 1001;

-- Host, previous and current. The leading sort key matches the existing index.
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT * FROM history_bench WHERE service_id IS NOT DISTINCT FROM NULL::uuid
AND collected_at BETWEEN now() - interval '7 days' AND now()
ORDER BY collected_at DESC, id DESC LIMIT 1001;

EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT * FROM history_bench WHERE service_id IS NULL
AND collected_at BETWEEN now() - interval '7 days' AND now()
ORDER BY service_id, collected_at DESC, id DESC LIMIT 1001;
ROLLBACK;
