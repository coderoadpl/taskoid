# PostgreSQL backup and disaster recovery

Two targets share one backup format — a PostgreSQL custom-format `pg_dump` (PostgreSQL 16 by default; selectable via `docker-compose.pg17.yml`, `BACKUP_PG_MAJOR` and `RESTORE_PG_MAJOR` when the stack runs PostgreSQL 17 on the way back from a PostgreSQL 17 managed server), encrypted with GPG AES-256 under a symmetric passphrase, published atomically next to a SHA-256 sidecar only after it decrypts again and `pg_restore --list` reads its catalog — and one restore script, `restore.sh`:

- **Docker Compose self-host** (`docker-compose.prod.yml`, PRD §12.6): the `backup` profile runs `backup.sh` hourly beside the stack; the optional `backup-offsite` profile copies the encrypted artifacts to an S3-compatible bucket. See [Docker Compose self-host](#docker-compose-self-host).
- **Hosted (k3s CronJob)**: the manifests below back up the hosted Neon database from the owner's k3s VPS. See [k3s CronJob for the hosted database](#k3s-cronjob-for-the-hosted-database).

The restore drill is timed against NFR-9 (restore < 30 min) three ways: `pnpm run dr:drill` on a dev host, the `dr-acceptance` workflow on a fresh compose stack in CI, and the quarterly checklist at the end of this file. The first two have green runs; the first `dr-acceptance` run took 80 s (see [CI drill](#ci-drill-dr-acceptance)).

## Docker Compose self-host

### Create and protect the key

Generate the passphrase on the self-host machine, readable only by root, and keep a second copy in the owner's password manager or offline vault. Losing both copies makes every backup unrecoverable; rotating the key means keeping the old one until every backup encrypted with it has expired.

```bash
umask 077
mkdir -p secrets
openssl rand -base64 48 > secrets/backup-passphrase
chmod 600 secrets/backup-passphrase
```

`secrets/` and `backups/` are git-ignored and excluded from the Docker build context (`.dockerignore`), so neither the key nor an artifact can land in an image layer. The passphrase reaches the container only as the compose secret `backup_passphrase` (a read-only file at `/run/secrets/backup_passphrase`); `backup.sh` and `restore.sh` hand GPG the file path with `--passphrase-file`, so the value never appears in an environment variable, a command line, `docker inspect` or a log. `scripts/backup-scripts.test.ts` (part of `pnpm run check`) runs both scripts against a real GPG with a recording wrapper and fails if the passphrase shows up in any argv, child environment or output.

### Schedule, retention and offsite copy

```bash
docker compose -f docker-compose.prod.yml --profile backup up -d
docker compose -f docker-compose.prod.yml --profile backup logs backup
```

The `backup` service (the stack's own `postgres:16` image by default, or `postgres:17` with `BACKUP_PG_MAJOR=17` when stacked with `docker-compose.pg17.yml`, so `pg_dump` and `pg_restore` always match the server) takes one backup at start and then starts one every `BACKUP_INTERVAL_SECONDS` (default 3600), measured from the start of the previous run, so snapshots stay an interval apart whatever a dump takes; a run that outlasts the interval is followed by the next one a second later. Snapshots are therefore one interval apart (the RPO ≤ 1 h of NFR-9); the honest worst-case data loss is the interval plus the time one run needs to publish, so lower the interval if that margin matters for a large database. Each run is a separate `backup.sh once` process, so any failing step aborts that run. Each run streams `pg_dump --format=custom` into `gpg --symmetric --cipher-algo AES256`, stages the encrypted dump in the private temporary directory, decrypts it into the container's private tmpfs, reads the catalog with `pg_restore --list`, deletes the plaintext, makes room on the backup volume, copies the verified encrypted dump to `.taskoid-<UTC>-<random>.dump.gpg.partial`, writes the sidecar and renames it into place first and the artifact last, so a visible `.dump.gpg` always has its `.sha256`; a stop signal that arrives during the two renames, whether it reaches the script alone or its whole process group (a Ctrl-C or a timeout), is held until both are done, then the run exits without rotating. If any step fails the partial file is removed and nothing is published; the loop logs the failure and tries again on the next interval. A successful run also writes `.last-success` (UTC time) for monitoring.

Direct callers can set `BACKUP_TABLE_COUNTS_SQL` to the absolute path of
[`table-counts.sql`](table-counts.sql). This opt-in requires `psql`: a read-only
repeatable-read transaction supplies both the counts and the exported snapshot
used by `pg_dump --snapshot`. Count readiness waits at most
`BACKUP_COUNTS_TIMEOUT_SECONDS` (default `60`; a positive whole number without
leading zeros). Set it in the backup process environment for larger databases.
The same duration is set as PostgreSQL `SET LOCAL statement_timeout` immediately
after `BEGIN`: it bounds each counting statement's execution, including lock
waits, and aborts the transaction and releases its locks even if the `psql`
client has already exited. The readiness deadline also bounds the total wait
for all counts; terminating the client alone is not backend cancellation.
The snapshot-importing dump uses `--lock-wait-timeout=10s`: a queued schema
change must fail the backup promptly rather than keep application reads queued
behind it. A timeout publishes nothing and releases the counting transaction.
The backup publishes `<dump>.counts` (table names
and counts only, mode 600) before the checksum and dump, cleans it on a failed
publish, and rotates it with the artifact. Without the option the format and
requirements stay unchanged. The [in-cluster backup wrapper](../k8s/README.md#in-cluster-database-test-1-only)
enables it and uploads the metadata before exposing the off-site dump; other
callers must arrange that upload themselves.

Settings, all from `.env` (compose interpolation) except the bucket credentials:

| Variable | Default | Meaning |
|---|---|---|
| `COMPOSE_FILE` | `docker-compose.prod.yml` | Set to `docker-compose.prod.yml:docker-compose.pg17.yml` when running PostgreSQL 17 on a fresh `pgdata_17` volume (way-back from a PostgreSQL 17 server) so the original PostgreSQL 16 `pgdata` volume stays untouched. Once set in `.env`, use plain `docker compose` (never `-f docker-compose.prod.yml` alone, which starts PostgreSQL 16 on `pgdata`) and never run `docker compose down --volumes` (which deletes the active data volume). |
| `BACKUP_HOST_DIR` | `./backups` | Host directory for the encrypted artifacts. Keep it outside the compose volumes so `docker compose down -v` cannot take it. |
| `BACKUP_PASSPHRASE_HOST_FILE` | `./secrets/backup-passphrase` | Host path of the passphrase file. |
| `BACKUP_INTERVAL_SECONDS` | `3600` | Time between runs, in whole seconds without leading zeros (`0600` is refused, never read as octal). |
| `BACKUP_RETENTION_DAYS` | `14` | Local artifacts older than this are deleted after each successful run; capacity pressure may remove older pairs sooner, keeping the newest previous checksum-verified pair. Whole days without leading zeros. |
| `BACKUP_MAX_KIB` | unset | Optional cap on local directory usage in KiB; the in-cluster job sets 2097152 because local-path PVC requests are not quotas. |
| `BACKUP_PREFIX` | `taskoid` | Artifact name prefix (letters, digits, `_`, `-`). |
| `BACKUP_UID` / `BACKUP_GID` | `0` / `0` | User the backup containers run as; set them to an unprivileged owner of `BACKUP_HOST_DIR` and the passphrase file. |
| `BACKUP_S3_BUCKET`, `BACKUP_S3_PREFIX`, `BACKUP_S3_PROVIDER`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION` | unset | The optional offsite copy (no secrets). |
| `BACKUP_S3_ENV_FILE` | `./secrets/backup-offsite.env` | Host path of the mode-600 file holding the bucket credentials (below); only `backup-offsite` reads it. |

The encrypted staging copy and decrypted verification copy live in the private temporary directory (`/tmp` by default), so it needs space for both at once, on storage independent of `/backups`. Compose uses tmpfs; the in-cluster 2 GiB job uses a 256 MiB memory-backed `/tmp` under its existing 512 MiB memory limit. Both copies and GPG overhead must fit there; dumps near 128 MiB need larger staging and memory limits. Capacity retention starts only after verification, checks that the full reclaim plan can fit the replacement before deleting history, keeps the newest previous checksum-verified pair and reserves the new encrypted size plus 1 MiB for publication. It refuses to delete that last recovery point if the replacement cannot fit; enlarge the volume in that case. The compose container uses tmpfs `/tmp`, so the host needs free RAM for both copies; when the database outgrows that, mount a private disk-backed volume into the `backup` service and point `BACKUP_TMPDIR` at it.

The offsite copy is optional and never needed for a restore drill. The bucket credentials never go in `.env`: the internet-facing `app` service loads that file whole. Put them in their own file, which only `backup-offsite` reads (Compose 2.24 or newer, for the optional `env_file`), set the non-secret `BACKUP_S3_*` keys in `.env`, then add the profile:

```bash
umask 077
install -m 600 /dev/null secrets/backup-offsite.env
```

Open `secrets/backup-offsite.env` in a local editor and enter exactly these keys:

```dotenv
RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID=ACCESS_KEY_ID
RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY=SECRET_ACCESS_KEY
```

```bash
docker compose -f docker-compose.prod.yml --profile backup --profile backup-offsite up -d
```

`offsite.sh` refuses to start without both keys.

`backup-offsite` runs `offsite.sh` in the `rclone/rclone` image: every interval it copies the published `.dump.gpg` files and their sidecars (never a partial file, never plaintext) to `s3://<bucket>/<prefix>/` with `--immutable`. Bucket lifecycle, versioning or object lock and a failure domain independent of the host are the bucket's job.

### Restore

Copy one `.dump.gpg` and its `.sha256` sidecar into a root-only directory, then run from the repository root on the self-host machine (Docker with Compose v2, GPG and `sha256sum` installed):

```bash
PASSPHRASE_FILE=secrets/backup-passphrase \
RESTORE_CONFIRM=taskoid \
./ops/backup/restore.sh /root/restore/taskoid-YYYYMMDDTHHMMSSZ-XXXXXX.dump.gpg
docker compose -f docker-compose.prod.yml up -d app
curl --fail --silent --show-error http://127.0.0.1:46317/api/health/ready
docker compose -f docker-compose.prod.yml --profile edge --profile backup up -d
```

Scheduled backups and Caddy stay off until the last command runs; add `--profile backup-offsite` to it when the offsite copy is configured.

`RESTORE_CONFIRM` must equal the name of the database that will be replaced (`POSTGRES_DB`, `taskoid` by default). Before touching any container, the script refuses when `COMPOSE_ENV_FILES` is set or when `.env` sets `COMPOSE_FILE` without an identical shell `COMPOSE_FILE` (or in a form the script cannot read with certainty), checks that the configured `postgres` image major (when tagged) matches `RESTORE_PG_MAJOR` (default `16`), and reads `POSTGRES_DB` from `docker compose config`. Once Postgres is up it checks that the running service uses the same database and that both the `pg_restore` client major and the PostgreSQL server major (`SHOW server_version_num`) match `RESTORE_PG_MAJOR` before stopping services or dropping the database. It waits for Postgres over TCP, which the image's temporary first-boot init server never listens on, so a fresh volume cannot be restored into mid-initialization; if Postgres fails to become ready (for example on a volume created by another PostgreSQL major, which PostgreSQL leaves unchanged), inspect `docker compose logs postgres`. The script refuses a plain unencrypted `pg_dump` file, requires the sidecar and checks the SHA-256 before decrypting, refuses anything GPG does not report as integrity-protected (`DECRYPTION_OKAY`), decrypts into a root-only temporary directory, checks the catalog, stops the app, Caddy and the backup services, drops and recreates the database, restores without ownership or grants, analyzes it and deletes the plaintext. Public services stay stopped until you start them. `COMPOSE_DIR` and `COMPOSE_FILE` (colon-separated list, or separated by `COMPOSE_PATH_SEPARATOR`) select another compose project or stack an override such as `docker-compose.prod.yml:docker-compose.pg17.yml`; `TMPDIR` moves the decrypted copy. Once `.env` sets `COMPOSE_FILE`, run plain `docker compose` (never `-f docker-compose.prod.yml` alone) and never run `docker compose down --volumes`.

`RESTORE_MODE=direct` restores with the PostgreSQL client tools on `PATH` into `RESTORE_DATABASE` over the libpq environment (`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`) instead of a compose service; `RESTORE_CONFIRM` must then equal `RESTORE_DATABASE`. It requires both the `pg_restore` client major and the target server major (`SHOW server_version_num`) to match `RESTORE_PG_MAJOR` (default `16`) before dropping the target database. Set `RESTORE_PG_MAJOR=17` (alongside `COMPOSE_FILE=docker-compose.prod.yml:docker-compose.pg17.yml` in Compose mode, or PostgreSQL 17 client and server in direct mode) when restoring a PostgreSQL 17 dump — see [the k8s cutover way-back procedure](../k8s/README.md#way-back-to-the-old-host). The local drill uses direct mode.

### Local timed drill (`pnpm run dr:drill`)

```bash
pnpm run db:up
pnpm run dr:drill
```

The drill runs on the native dev stack and touches only `taskoid_dr_source` and `taskoid_dr_restore` (never `taskoid`, `taskoid_smoke`, `taskoid_e2e` or `taskoid_demo`). Before the first drop it checks the resolved URLs: the server must be `localhost`, `127.0.0.1` or `::1` on port 46354 unless `DR_DRILL_ALLOW_HOST=<host>:<port>` names another one, and a `DATABASE_URL` carrying `host`, `hostaddr`, `port`, `dbname` or `service` in its query is refused, so node-postgres and the libpq tools cannot reach different servers. The backup, restore and migration steps run under the remaining NFR-9 budget, so a hung `pg_dump` or `pg_restore` fails the drill at 30 minutes. Each of those steps runs in its own process group: a Ctrl-C on the drill is forwarded to the running step, which still gets the 5-second grace period before a SIGKILL, and the drill then stops its servers and deletes its scratch directories; a second Ctrl-C kills the step at once and exits. It creates, migrates and seeds the source database, boots the real server on it and writes a workload through the CLI (a project with sections, two labels, tasks with labels and a subtask, a move between sections, a completion and an `audit revert`), captures projects, labels, tasks, trash and the whole audit log through the CLI, stops the server and counts the rows of every table (`table-counts.sql`). It then runs `backup.sh once` with a throwaway passphrase, restores the artifact with `restore.sh` in direct mode into a freshly dropped and recreated `taskoid_dr_restore`, compares the row counts, runs the startup migrations (a no-op), boots the real server on the restored database and requires the CLI to answer exactly as before. The result lands in `test-results/dr-drill.json`; the drill fails above 30 minutes. One-time provisioning of the client binaries is timed separately and is not part of the drill time.

Measured on elitedesk-800-g5 (2026-11-24, PostgreSQL 16.15 server, 16.16 client): **35.0 s** end to end — source database 7.8 s, CLI workload 15.9 s, backup 1.5 s, restore 0.9 s, restored-stack verification 7.7 s; 26 tables, 125 rows and 20 audit events identical after restore.

**PostgreSQL 16 client binaries on a dev host.** The native dev Postgres package ships only `postgres`, `initdb` and `pg_ctl`, so the drill finds `pg_dump`/`pg_restore` in this order: `TASKOID_PG_CLIENT_BIN` (a directory with a PostgreSQL 16 client), a PostgreSQL 16 `pg_dump` on `PATH`, a previously verified cache, and otherwise a user-space download without root and without touching system packages (`scripts/pg-client.ts`). The download fetches the PostgreSQL Global Development Group signing key and the `noble-pgdg` `InRelease` from `apt.postgresql.org`, verifies the `InRelease` signature with GPG against the pinned key fingerprint `B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8`, checks `Packages.gz` against the SHA-256 in that signed file, checks the newest `postgresql-client-16` and `libpq5` `.deb` files against the SHA-256 in the index, unpacks them with `dpkg-deb -x` into `~/.cache/taskoid-pg-client/<version>/` and records what it verified in `.verified.json`. `TASKOID_PGDG_SUITE` picks another suite (for example `bookworm-pgdg`); `TASKOID_PG_CLIENT_CACHE` moves the cache.

### CI drill (`dr-acceptance`)

**Status: active.** The workflow lives at `.github/workflows/dr-acceptance.yml`. Its first run on 2026-11-28 ([run 46187835846](https://github.com/coderoadpl/taskoid/actions/runs/46187835846)) went green: `Restore drill: 80s from destroy to a green smoke (NFR-9 limit 1800s)`. That run is the end-to-end evidence for the compose backup service and the restore into a fresh stack; the compose-mode tests of `restore.sh` still stub Docker.

The `dr-acceptance` workflow (weekly, on demand, and on pull requests that touch `ops/backup/**`, the compose files, the `Dockerfile` or the drill scripts) builds the compose stack with demo data, writes the same CLI workload (`pnpm run dr:acceptance write`), stops the app, counts rows, runs the `backup` service once, destroys the stack with its volumes, restores into a fresh stack with `restore.sh`, compares the row counts, starts the app, checks the CLI answers (`dr:acceptance verify`), runs `pnpm run smoke:remote` against it and records the time from the destroy to a green smoke in the job summary, failing at 30 minutes.

## k3s CronJob for the hosted database

This package runs on the owner's k3s VPS. It does not run in GitHub Actions and no production credential belongs in GitHub, this repository, a shell command, or shell history.

The CronJob connects directly to the production Neon database once per hour with PostgreSQL 16 `pg_dump`. It streams a custom-format dump into GPG AES-256 symmetric encryption, writes it atomically to a k3s `local-path` PVC, and uploads that same encrypted file and a SHA-256 sidecar to an S3-compatible bucket with rclone. A run is successful only after both the local artifact and the offsite copy succeed.

Validation is end to end: the artifact is decrypted again and its catalog read with `pg_restore --list` before it is published. That check needs a transient plaintext copy, which is written to the backup container's private `emptyDir` and deleted immediately — never to the PVC, never to the volume shared with the upload container, and never offsite. Only the encrypted `.dump.gpg` and its checksum leave the node.

Local encrypted backups are retained for 14 days (`RETENTION_DAYS` in `cronjob.yaml`). Rotation runs as soon as the local artifact is final, before the run waits on the upload, so a prolonged offsite outage cannot fill the PVC with an unbounded backlog. Offsite lifecycle and retention are owned by the bucket and should keep at least 35 days with object versioning or object lock when the provider supports it. The bucket must be in a failure domain independent of the VPS and Neon.

The cold standby is the repository's Docker self-host stack: Node, PostgreSQL (16 by default; stack `docker-compose.pg17.yml` with `RESTORE_PG_MAJOR=17` when restoring a PostgreSQL 17 dump), and Caddy — the `docker-compose.prod.yml` target described in [the self-host section of the development guide](../../docs/development.md#self-host-with-docker). During an incident, restore a dump into its local PostgreSQL service, verify it, start the application, and flip low-TTL DNS to the VPS.

The operating target is a roughly one-hour RPO and a 30–60 minute RTO, and both numbers only hold under stated conditions. The RPO is the age of the newest *successful* run, so the honest worst case is one schedule interval plus one dump duration — and everything written after it is lost unless Neon itself survives and Neon PITR can be used instead. The RTO assumes the standby VPS already holds the production commit **and a pre-built application image**; a cold `docker compose build` on an unprepared host adds several minutes and breaks the budget below. Measure both in the quarterly drill rather than trusting the table.

### Files

- `namespace.yaml` creates the isolated namespace.
- `secret.template.yaml` documents required Secret keys and contains placeholders only.
- `pvc.yaml` requests 20 GiB from k3s `local-path`.
- `cronjob.yaml` installs the hourly backup.
- `restore.sh` replaces the cold standby database from an encrypted dump (shared with the compose target).

### Prerequisites

- A Kubernetes 1.27-or-newer k3s cluster on the owner's VPS and `kubectl` configured for it.
- The k3s `local-path` StorageClass.
- Network egress from the namespace to Neon and the S3 endpoint.
- An existing private S3-compatible bucket and credentials restricted to that bucket and prefix.
- A direct, non-pooled production Neon connection string with read access sufficient for `pg_dump`.
- OpenSSL on the owner-controlled machine used to generate the key.
- Docker with Compose v2, GPG, `sha256sum`, and the repository checkout on the cold-standby VPS.
- Enough PVC and offsite capacity for the selected retention, plus node ephemeral storage for one decrypted copy of an artifact — the verification step decrypts into the pod's `emptyDir`.

The manifests run `postgres:16-bookworm` and `rclone/rclone:1.71.0`. Confirm both tags resolve on the VPS before the first run and raise them to the current PostgreSQL 16.x and rclone 1.x builds if they do not; the only hard constraint is that `pg_dump` stays major version 16, matching the self-host stack's `postgres:16`.

The default 20 GiB PVC holds 14 days of hourly artifacts only while each encrypted dump stays under roughly 60 MiB. Read the real artifact size after the first run and either grow the PVC or shorten `RETENTION_DAYS` before the window closes.

PostgreSQL extensions used by production must also exist in the cold-standby PostgreSQL image. Test this quarterly rather than discovering an extension mismatch during an incident.

### Create and protect the key

Generate the symmetric encryption key on an owner-controlled machine:

```bash
umask 077
openssl rand -base64 48 > /root/taskoid-backup-passphrase
chmod 600 /root/taskoid-backup-passphrase
```

Store a second copy in the owner's password manager or offline recovery vault. Loss of both copies makes every backup unrecoverable. Rotating this key requires retaining the old key until every backup encrypted with it has expired.

### Install

Run these commands from this directory on the k3s VPS:

```bash
kubectl apply -f namespace.yaml
install -m 600 /dev/null /root/taskoid-backup.env
```

Open `/root/taskoid-backup.env` in a local editor and enter exactly these keys:

```dotenv
DATABASE_URL=postgresql://USER:PASSWORD@NEON_HOST/DATABASE?sslmode=require
S3_PROVIDER=Other
S3_ENDPOINT=https://S3_ENDPOINT
S3_REGION=REGION
S3_ACCESS_KEY_ID=ACCESS_KEY_ID
S3_SECRET_ACCESS_KEY=SECRET_ACCESS_KEY
S3_BUCKET=BUCKET
S3_PREFIX=taskoid/production
```

Use Neon's direct endpoint rather than its pooled endpoint. Keep Neon at a server version PostgreSQL 16 `pg_dump` can read until this package and the self-host stack are upgraded together. Use the rclone S3 provider name required by the service, such as `AWS`, `Cloudflare`, `Minio`, or `Other`. Keep the prefix free of a leading slash. `secret.template.yaml` is a reference template; never apply it without replacing every placeholder, and never commit a populated copy.

Append the passphrase to the same env file, create the Secret from that single file without putting values on a command line, and destroy the file. Everything goes through one `--from-env-file` because kubectl refuses to combine `--from-env-file` with `--from-file` in a single `create secret` call:

```bash
printf 'backup-passphrase=%s\n' "$(cat /root/taskoid-backup-passphrase)" \
  >> /root/taskoid-backup.env
kubectl create secret generic taskoid-backup-secrets \
  --namespace taskoid-backup \
  --from-env-file=/root/taskoid-backup.env \
  --dry-run=client \
  --output yaml |
  kubectl apply -f -
shred -u /root/taskoid-backup.env
kubectl apply -f pvc.yaml
kubectl apply -f cronjob.yaml
kubectl get cronjob,pvc -n taskoid-backup
```

Keep the root-owned passphrase file off shared or agent-accessible machines. The Secret is the live k3s copy; the independently stored encryption key is part of DR.

To change the local retention or PVC size, edit the manifest before installation. Reducing an existing PVC is not supported. Ensure the bucket lifecycle is configured independently because the CronJob never deletes offsite objects.

### First-run verification

Start one job immediately:

```bash
job="taskoid-backup-manual-$(date -u +%Y%m%d%H%M%S)"
kubectl create job \
  --namespace taskoid-backup \
  --from=cronjob/taskoid-postgres-backup \
  "$job"
kubectl wait \
  --namespace taskoid-backup \
  --for=condition=complete \
  --timeout=45m \
  "job/$job"
kubectl logs --namespace taskoid-backup "job/$job" --container backup
kubectl logs --namespace taskoid-backup "job/$job" --container upload
```

Both logs must name the same `.dump.gpg` artifact, and the job must complete. Confirm that the artifact and its `.sha256` sidecar exist in the bucket. Confirm the CronJob's next schedule:

```bash
kubectl get cronjob taskoid-postgres-backup \
  --namespace taskoid-backup
kubectl get jobs \
  --namespace taskoid-backup \
  --sort-by=.metadata.creationTimestamp
```

Finish installation only after downloading the first offsite object to an isolated location and completing the restore drill below. A successful upload alone does not prove recoverability.

### Routine monitoring

Alert when no successful Job has completed for two hours, when a Job fails, when PVC use exceeds 80%, or when the bucket rejects uploads. Kubernetes retains only a small Job history, so ship Job status and container logs to the owner's monitoring system.

After changing the Neon URL, S3 credentials, endpoint, bucket, or encryption key, update the Secret with the same `kubectl create secret ... --dry-run=client | kubectl apply -f -` flow and run an immediate verification job.

### Restore drill

Use an isolated VPS or an isolated Compose project. Check out the exact production commit when possible. Do not point the drill at production DNS.

Prepare the stack first, from the repository root, following [the self-host section of the development guide](../../docs/development.md#self-host-with-docker). Building the image up front is what keeps the measured RTO honest — a build during an incident is not part of the budget:

```bash
cp .env.example .env    # fresh BETTER_AUTH_SECRET, local Postgres credentials,
                        # base URL, domain and Caddy settings — never production values
docker compose -f docker-compose.prod.yml build app
```

Download one `.dump.gpg` object and its `.sha256` sidecar from offsite storage into a root-only directory. Give the sidecar the exact name `<dump>.sha256`. Then run from this directory, with `RESTORE_CONFIRM` set to the name of the compose database that will be replaced (`POSTGRES_DB`, `taskoid` by default):

```bash
PASSPHRASE_FILE=/root/taskoid-backup-passphrase \
RESTORE_CONFIRM=taskoid \
./restore.sh /root/restore/taskoid-YYYYMMDDTHHMMSSZ-XXXXXX.dump.gpg
```

The script defaults `COMPOSE_DIR` to the repository root and `COMPOSE_FILE` to `docker-compose.prod.yml`; override them only for an isolated Compose project. What it checks before and during the restore is listed under [Restore](#restore) above. Set `TMPDIR` to a root-only filesystem with enough free space for the decrypted dump when `/tmp` is too small.

Start and verify the application. The entrypoint runs migrations on startup and finds the restored schema already at the current revision:

```bash
cd ../..
docker compose -f docker-compose.prod.yml up -d app
curl --fail --silent --show-error http://127.0.0.1:46317/api/health/live
curl --fail --silent --show-error http://127.0.0.1:46317/api/health/ready
docker compose -f docker-compose.prod.yml logs --tail=100 app
```

Run the repository's remote smoke flow against the isolated endpoint if it is reachable under a drill-only hostname. Verify a known tenant, user, and recent record without exposing their contents in logs. Start Caddy only after its DNS and `APP_BASE_URL` settings are correct:

```bash
docker compose -f docker-compose.prod.yml --profile edge up -d caddy
```

Record the selected artifact timestamp, restore start and finish times, application-ready time, dump age, row-count checks, and any manual intervention. Destroy or securely erase drill data after recording non-sensitive results.

### Cold-standby failover

Keep the Docker self-host configuration prepared on the owner's VPS, but do not run the app publicly until failover. "Prepared" means the production commit is checked out, `.env` is filled in with standby-only values, and `docker compose -f docker-compose.prod.yml build app` has already produced the image — the RTO budget below assumes all three. Set the production DNS TTL to 300 seconds or lower during normal operations; lowering it after an outage does not expire already cached records.

Use this incident sequence:

1. Declare the incident, freeze production releases and writes where possible, and record the start time.
2. Decide whether Neon PITR or the latest successful offsite dump gives the best safe recovery point. Record the chosen recovery timestamp and expected data-loss window.
3. Confirm the VPS is on the production commit with a built image and a configured `.env`; rebuild only if it drifted. Use a standby-only auth secret held by the owner; never copy production credentials through GitHub.
4. Download the chosen encrypted dump and sidecar from offsite storage. Verify their timestamps and permissions.
5. Run `restore.sh`. Keep the application and Caddy stopped after it finishes.
6. Start the app, run liveness, readiness, login, tenant-routing, and critical-data checks over the VPS address or a hosts-file override.
7. Start Caddy and confirm the internal domain-check path remains network-internal.
8. Change the production A/AAAA or CNAME record to the VPS. Remove stale address families that do not route to the VPS.
9. Watch authoritative DNS, public resolution, TLS issuance, error rate, and login from an external network until the low TTL has elapsed.
10. Announce recovery with the restore point, estimated data loss, and observed RTO. Keep releases frozen until backup and monitoring are healthy on the standby.

Suggested RTO budget:

| Window | Outcome |
|---|---|
| 0–10 min | Incident declared, restore point selected, DNS owner ready |
| 10–30 min | Dump downloaded, decrypted, restored, and analyzed |
| 30–45 min | App, tenant routing, auth, and critical data verified |
| 45–60 min | DNS flipped, TLS and external checks green |

Do not overwrite or delete the incident dump, source sidecar, old DNS values, or Neon recovery points until the owner explicitly closes the incident. Failback is a separate migration: quiesce writes, take a fresh backup from the active VPS database, restore into a new managed target, verify, then flip DNS under another change window.

### Quarterly failover-test checklist

- [ ] Name an owner, test window, rollback decision-maker, and communications channel.
- [ ] Confirm production DNS TTL is 300 seconds or lower at least one old-TTL interval before the test.
- [ ] Confirm the latest successful Kubernetes Job is less than two hours old.
- [ ] Confirm local PVC rotation leaves the expected 14-day encrypted window and free space remains above 20%.
- [ ] Confirm the standby VPS still holds the production commit and a pre-built application image.
- [ ] Confirm offsite lifecycle, versioning or object lock, access logging, and credential expiry.
- [ ] Select a random offsite backup from the quarter rather than the newest object.
- [ ] Recover the encryption key from the independent password manager or offline vault.
- [ ] Verify the SHA-256 sidecar, decrypt, list the dump, and restore it into an isolated PostgreSQL 16 Compose stack.
- [ ] Verify required PostgreSQL extensions, schema migration startup, liveness, readiness, authentication, tenant routing, and representative recent data.
- [ ] Measure achieved RPO from artifact time and RTO from declaration to external readiness.
- [ ] Exercise the DNS change and rollback on a drill hostname, or perform an approved production failover and failback window.
- [ ] Verify Caddy obtains TLS only for a verified tenant domain and the internal check is not publicly reachable.
- [ ] Confirm a new backup succeeds after the restored stack is active.
- [ ] Restore original DNS, stop public standby services, and securely erase drill data.
- [ ] Record evidence, timings, gaps, owners, and due dates; treat any failed restore or missed hourly backup as an incident.

The capacity behavior above belongs to `backup.sh` (Compose and
`ops/k8s/base/data`, the 2 GiB in-cluster database). The legacy hosted-Neon
`ops/backup/cronjob.yaml` has a separate inline implementation and a 20 GiB PVC;
it does not use this script or capacity policy. It still requires free disk
space and age-based rotation can stall when full. It is not the managed
PostgreSQL backup service used by current prod-1.
