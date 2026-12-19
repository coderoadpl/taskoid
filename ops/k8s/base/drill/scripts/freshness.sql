WITH dump AS (
  SELECT to_timestamp(:'dump_stamp', 'YYYYMMDD"T"HH24MISS') AS taken_at
)
SELECT CASE WHEN now() - dump.taken_at <= make_interval(secs => :'max_dump_age_seconds'::integer)
            THEN 'dump-fresh' ELSE 'dump-stale' END,
       CASE WHEN (SELECT max(at) FROM audit_events) >= dump.taken_at - make_interval(secs => :'audit_window_seconds'::integer)
            THEN 'audit-fresh' ELSE 'audit-stale' END
FROM dump;
