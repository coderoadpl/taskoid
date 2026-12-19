\set ON_ERROR_STOP on

SELECT format('CREATE ROLE %I LOGIN', role_name)
FROM unnest(ARRAY['taskoid_migrator', 'taskoid_app', 'taskoid_backup']) AS role_name
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = role_name)
\gexec

GRANT pg_read_all_data TO taskoid_backup;

SELECT format('ALTER DATABASE %I OWNER TO taskoid_migrator', current_database())
\gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO taskoid_app, taskoid_backup', current_database())
\gexec

SELECT format('ALTER SCHEMA %I OWNER TO taskoid_migrator', nspname)
FROM pg_namespace
WHERE nspname NOT LIKE 'pg\_%' AND nspname NOT IN ('information_schema', 'public')
\gexec
SELECT format('ALTER %s %I.%I OWNER TO taskoid_migrator',
  CASE relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END,
  nspname, relname)
FROM pg_class
JOIN pg_namespace ON pg_namespace.oid = relnamespace
LEFT JOIN pg_depend ON pg_depend.objid = pg_class.oid AND pg_depend.deptype IN ('a', 'i')
WHERE relkind IN ('r', 'p', 'S', 'v', 'm')
  AND nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'
  AND pg_depend.objid IS NULL
\gexec
SELECT format('ALTER TYPE %I.%I OWNER TO taskoid_migrator', nspname, typname)
FROM pg_type
JOIN pg_namespace ON pg_namespace.oid = typnamespace
WHERE typtype = 'e' AND nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'
\gexec

SELECT format('ALTER ROUTINE %s OWNER TO taskoid_migrator', pg_proc.oid::regprocedure)
FROM pg_proc
JOIN pg_namespace ON pg_namespace.oid = pronamespace
LEFT JOIN pg_depend ON pg_depend.objid = pg_proc.oid AND pg_depend.deptype = 'e'
WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema' AND pg_depend.objid IS NULL
\gexec

SELECT format('GRANT USAGE ON SCHEMA %I TO taskoid_app', nspname)
FROM pg_namespace
WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'
\gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO taskoid_app', nspname)
FROM pg_namespace
WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'
\gexec
SELECT format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO taskoid_app', nspname)
FROM pg_namespace
WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'
\gexec

ALTER DEFAULT PRIVILEGES FOR ROLE taskoid_migrator GRANT USAGE ON SCHEMAS TO taskoid_app;
ALTER DEFAULT PRIVILEGES FOR ROLE taskoid_migrator GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO taskoid_app;
ALTER DEFAULT PRIVILEGES FOR ROLE taskoid_migrator GRANT USAGE, SELECT ON SEQUENCES TO taskoid_app;
