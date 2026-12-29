# Taskoid on `prod-1`: k3s + Flux deployment

The manifests, operator scripts and runbook for running Taskoid on the owner's
k3s cluster. Every value in angle brackets is a placeholder. Nothing here holds
a secret value: only Secret names and key names.

**Status: not deployed to `prod-1`.** The database lives outside the cluster, on
a managed PostgreSQL server that several applications share. The rehearsals of
2026-12-25 (§11) ran with the earlier in-cluster database, which `test-1` still
uses. The owner decisions (§13) and the cluster requirements (§14) come before
the first promotion.

## 1. Ground rules

- `prod-1` is owner-reserved. No agent holds a kubeconfig, an SSH key or a
  hosting identity for it. Agents deliver reviewed manifests, an image digest
  and a commit SHA; the owner promotes.
- Deploys happen only through git: Flux reconciles a production repository that
  only the owner can push to, and verifies the signature of its `HEAD` commit.
- An agent verifies a deploy without cluster access:
  `GET https://<TASKOID_HOST>/api/health` returns `{ version, sha }`.
- Everything is rehearsed first on the disposable cluster (`test-1`) with a mock
  issuer and throwaway data. No production data or secret ever goes there.
- The instance holds the owner's real task data on a reachable host, so the plan
  assumes SIL-2 recoverability: automatically tested backups, a rehearsed restore
  under 30 minutes, production secrets out of agent reach. The owner confirms
  the class before the first deploy.

## 2. Topology

```
                         Internet
                            |
                    Traefik (kube-system)  TLS by cert-manager
                            |
   namespace taskoid        v
   +--------------------------------------------------------------+
   |  Service taskoid-web -> Deployment taskoid-web (1 pod)       |
   |     better-auth + together-only, SPA, live stream, ROLE=all  |
   |                                                              |
   |  Deployment taskoid-tailnet (1 pod, optional)                |
   |     app (tailscale-single-owner, 127.0.0.1) + tailscaled     |
   |     sidecar (userspace, Serve -> 127.0.0.1:46317)            |
   |                                                              |
   |  Job taskoid-migrate (per release)                           |
   |  Service <DATABASE_HOST> (ExternalName)                      |
   +--------------------------------------------------------------+
                            |  TLS, verify-full
                            v
   managed PostgreSQL, shared with other applications
   its backup job runs outside this repository and covers every database

   namespace taskoid-gitops : GitRepository, 3 Kustomizations, reconciler SA
```

Egress: `taskoid-web` to the identity provider (issuer, JWKS, token endpoint) on
443; every database client to `<DATABASE_ADDRESS>` on `<DATABASE_PORT>`; the
tailnet sidecar to the Tailscale control plane and relays. Nothing else leaves
the namespaces.

## 3. Layout

```
ops/k8s/
  README.md                         this runbook
  base/
    managed-data/  networkpolicies.yaml  database.yaml       (prod-1: external database)
    data/      (test-1 only) postgres-statefulset.yaml  postgres-service.yaml  pvc.yaml
               networkpolicies.yaml  backup-cronjob.yaml  scripts/ (ConfigMap taskoid-backup-scripts)
    migrate/   migrate-config.yaml  job.yaml
    app/       web-config.yaml  web-deployment.yaml  web-service.yaml  ingress.yaml
    tailnet/   deployment.yaml  serve-config.yaml            (optional component)
    drill/     (test-1 only) restore-verify-cronjob.yaml  networkpolicies.yaml  scripts/ (ConfigMap taskoid-drill-scripts)
  overlays/
    prod-1/    data  migrate  migrate-cutover  migrate-own-accounts  app  app-cutover
               app-own-accounts  app-own-accounts-stopped  tailnet  params.example.env
    test-1/    stack (with the mock issuer)  drill  generate-throwaway-secrets.sh
  bootstrap/prod-1/
    stage-1-namespaces.yaml         owner applies
    stage-2-rbac-network.yaml       owner applies
    stage-3-gitops.yaml             owner applies, Kustomizations suspended
  scripts/
    create-secrets.sh  first-account.sh  password-link.sh  database-shell.sh  database-client.pl
    promote.sh  readback.sh  rollback-cutover.sh
    bootstrap-roles.sh  database-roles.sql  restore.sh       (in-cluster database only)
```

The two generated ConfigMaps of `base/data` and `base/drill` take `backup.sh`, `restore.sh` and
`table-counts.sql` from [`ops/backup`](../backup/README.md), outside the
kustomization root, so every render needs the load restrictor lifted:

```bash
kubectl kustomize --load-restrictor LoadRestrictionsNone ops/k8s/overlays/test-1/stack
```

That command only renders to stdout. `promote.sh` runs it for the owner; the
production repository receives only the rendered output under
`clusters/prod-1/taskoid/{data,migrate,app}`.

Placeholders are substituted at promotion from a parameter file the owner keeps
outside this repository ([`params.example.env`](overlays/prod-1/params.example.env)
lists the keys with example values; none of them is a secret). `promote.sh`
sets `<APP_DIGEST>`, `<RELEASE_SHA>` and `<CONFIG_REVISION>` itself.
The owner fills `<DATABASE_HOST>` in `stage-2-rbac-network.yaml` and
`<PRODUCTION_REPO_SSH_URL>` in `stage-3-gitops.yaml` in copies outside this
checkout (§12, step 6), and `<REHEARSAL_PATH>` only in the `test-1` overlay.

Before promoting, check out the exact `--sha` in the Taskoid source clone and
install its frozen dependencies with Node 24. The source `HEAD` must equal that
SHA. `gh` must be installed and authenticated: promotion verifies the image's
GitHub build attestation for the digest, source SHA, repository and release
workflow before rendering. If the release workflow has not published that
attestation, promotion refuses. YAML is parsed, scalar values are substituted
as strings, then serialized and parsed again before signing or writing to the
production clone. These local parser checks require no cluster access.

`overlays/prod-1/app` and `overlays/prod-1/app-cutover` are the two auth stages
of the app part, `overlays/prod-1/migrate` and `overlays/prod-1/migrate-cutover`
those of the migrate part (§12). The third stage, for an instance with Taskoid's
own accounts and no identity provider, has `app-own-accounts`,
`app-own-accounts-stopped` and `migrate-own-accounts`. The cutover kit that checks them sits at the
repository root: [`scripts/prod1-cutover.ts`](../../scripts/prod1-cutover.ts) behind
`pnpm run k8s:preflight-cutover`, `k8s:verify-cutover` and `k8s:rollback-drill`,
with its modules `scripts/prod1-*.ts` and their tests, none of which needs a
cluster.

## 4. Namespaces and quota fit

Two owner-created namespaces from the cluster's namespace template, both with
Pod Security `restricted` enforced: `taskoid` (app and migrate Job) and
`taskoid-gitops` (Flux source, Kustomizations, reconciler ServiceAccount).
Neither uses a volume claim, a `NodePort` or a `LoadBalancer`.

Requests and limits (memory / CPU), to be checked against the cluster capacity
gate before the first promotion:

| Workload | Requests | Limits | Ephemeral limit |
| --- | --- | --- | --- |
| `taskoid-web` | 256Mi / 100m | 512Mi / 1 | 256Mi |
| `taskoid-tailnet` app | 192Mi / 50m | 384Mi / 500m | 256Mi |
| `taskoid-tailnet` tailscaled | 64Mi / 20m | 128Mi / 200m | 128Mi |
| `taskoid-migrate` (transient) | 128Mi / 50m | 384Mi / 500m | 256Mi |

Steady state in `taskoid` is about 510Mi of memory requests.

## 5. GitOps objects (`taskoid-gitops`)

`stage-3-gitops.yaml` holds one `GitRepository` (`taskoid-production`, branch
`main`, `verify.mode: HEAD` against the Secret `taskoid-release-signers`) and
three **suspended** `Kustomization` objects, ordered by `dependsOn`:

| Kustomization | Path in the production repository | Target namespace | Notes |
| --- | --- | --- | --- |
| `taskoid-data` | `clusters/prod-1/taskoid/data` | `taskoid` | database address and certificate, network policies |
| `taskoid-migrate` | `clusters/prod-1/taskoid/migrate` | `taskoid` | `force: true`, a Job is immutable; 10 minute timeout |
| `taskoid-app` | `clusters/prod-1/taskoid/app` | `taskoid` | web, ingress, optional tailnet pod |

All three run as the ServiceAccount `taskoid-reconciler`. Its Roles
(`stage-2-rbac-network.yaml`) grant `create` on the kinds it manages and
`get/update/patch/delete` only on **named** resources. The one exception is
`list` on pods and ReplicaSets in `taskoid`, which Flux needs to judge whether a
workload is healthy. A new object therefore needs a new name in the Role, and
`config-regression/k8s-manifests.test.ts` fails until it is there. The same test fails when a ConfigMap or Secret is
applied by more than one Kustomization, or when a pod reads one that only a
later Kustomization in the `dependsOn` chain applies. The reconciler has no
rights on Secrets, ServiceAccounts or RBAC, and nothing it applies holds data.

A ready `taskoid-data` does not prove that the database answers: it holds only
an address and policies. `taskoid-migrate` is the first to connect.

Applying `stage-3-gitops.yaml` again sets `suspend: true` on all three. Before
applying, record which are suspended. Read the state with:

```sh
kubectl --context <context> -n taskoid-gitops get kustomizations.kustomize.toolkit.fluxcd.io -o custom-columns=NAME:.metadata.name,SUSPENDED:.spec.suspend
```

`true` means suspended; `<none>` or `false` means running. Then apply a freshly
filled copy ([§12, step 6](#12-cutover-owner-only-steps-are-marked)), because the
repository file still holds `<PRODUCTION_REPO_SSH_URL>`. Afterwards resume only
those that were running, in table order. Never resume `taskoid-app` while a
rollback is unfinished ([§12](#12-cutover-owner-only-steps-are-marked)).

## 6. Workloads

- **`taskoid-web`**: one pod, rolling update with one surge pod and none
  unavailable, the public listener behind Traefik. Startup, readiness (`/api/health/ready`) and liveness
  (`/api/health/live`) probes; `/tmp` is an `emptyDir`, the root filesystem is
  read-only.
- **`taskoid-migrate`**: a Job per release that runs the migrations as the role
  that owns the database, grants the app and backup roles their rights (§8), and
  in the cutover stage links the owner after them. The app depends on it, so a failed
  migration leaves the previous release serving. Its settings come from its own
  ConfigMap `taskoid-migrate-config`, never from `taskoid-web-config`: the app
  stage reconciles only after the Job succeeds, so on a fresh cluster the web
  configuration does not exist yet, and on an upgrade it would still be the
  previous release's.
- **`taskoid-tailnet`** (optional): the zero-login listener of
  [`docs/tailscale-single-owner.md`](../../docs/tailscale-single-owner.md) with
  a userspace `tailscaled` sidecar. `promote.sh --with-tailnet` renders it into
  the `app` directory. Every promotion renders the whole directory and Flux
  prunes what is missing, so while the listener is in use **every**
  `promote.sh` run needs the flag, in both stages and in a rollback. If the production clone already contains `app/tailnet.yaml`, omission is
  refused. Intentional removal requires `--without-tailnet`; Flux then removes
  the listener and the agents' access.

Every pod runs non-root with the `RuntimeDefault` seccomp profile, no service
account token and no service links; every container drops all capabilities,
forbids privilege escalation and has a read-only root filesystem, requests and
limits. Images are pinned by digest. Pod templates carry `taskoid/release-sha`
and `taskoid/config-revision` annotations, so a configuration-only promotion
also rolls the pods and re-runs the migrate Job.

### Database

The managed server gives no superuser and no right to create a schema, so the
`prod-1` overlays set `DATABASE_MIGRATIONS_SCHEMA=public`, which keeps the migration ledger next to the
tables. Never change it on a database that holds data: the migrations would run
again from the start.

Its certificate may carry a short host name that does not resolve in the
cluster. The Service `<DATABASE_HOST>` therefore has exactly the name in the
certificate and points to `<DATABASE_ENDPOINT>`, so clients can check both the
authority and the name. Every database client mounts the authority from the
ConfigMap `taskoid-database-ca`. Both `DATABASE_URL`s have the form

```
postgres://<role>:<password>@<DATABASE_HOST>:<DATABASE_PORT>/<database>?sslmode=verify-full&sslrootcert=/database-ca/ca.crt
```

| Parameter | Value |
| --- | --- |
| `DATABASE_HOST` | the name in the server certificate: one lower-case label |
| `DATABASE_ENDPOINT` | the public host name of the server |
| `DATABASE_ADDRESS`, `DATABASE_PORT` | the IPv4 address behind that name, alone, and the port; the network policy opens only this pair |
| `DATABASE_CA_BASE64` | the server's authority certificate in PEM, base64 on one line |
| `DATABASE_APP_ROLE`, `DATABASE_BACKUP_ROLE` | the roles that the migrate Job grants rights to |

The server must accept connections from the cluster's public address. When the
provider moves the server to another address or replaces its authority, change
the parameters and promote again.

### Network policy

`default-deny` (also applied by the owner in stage 2, before anything runs) plus
explicit allows in `taskoid`:

| Policy | Allows |
| --- | --- |
| `allow-dns` | every pod to cluster DNS |
| `web-ingress` | Traefik in `kube-system` to `taskoid-web` on 46317 |
| `web-egress` | `taskoid-web` to public addresses on TCP 443: the identity provider's discovery, token and JWKS endpoints, and `SENTRY_DSN` when set |
| `db-clients-egress` | pods labelled `taskoid/db-client: "true"` to `<DATABASE_ADDRESS>` on `<DATABASE_PORT>` |
| `tailnet-egress` | the tailnet pod to public addresses on TCP 443, UDP 3478 and UDP 41641, and to the cluster's API server, `<KUBE_API_ADDRESS>` on TCP 6443, where `tailscaled` keeps its node state |
| `acme-solver-ingress` | Traefik to cert-manager's HTTP-01 solver pods on 8089 |

"Public addresses" means `0.0.0.0/0` except the
private, carrier-grade NAT, link-local and loopback ranges. Standard network
policy cannot match a hostname; if the identity provider publishes stable egress
addresses, replace the `0.0.0.0/0` block of `web-egress` with them.
`k8s:preflight-cutover` refuses an issuer on any port other than 443, so the
sign-in never needs a wider rule; `config-regression/k8s-manifests.test.ts`
pins the egress of every workload to DNS, the database, public HTTPS and the API
server of the tailnet pod. That rule names the address behind the `kubernetes`
Service, not the Service address: the policy is enforced after the address
translation. `KUBE_API_ADDRESS` in the parameters file is the output of:

```bash
kubectl --context <context> -n default get endpointslices -l kubernetes.io/service-name=kubernetes -o jsonpath='{.items[*].endpoints[*].addresses[*]}:{.items[*].ports[*].port}{"\n"}'
```

It must print one IPv4 address and port 6443, the k3s default; put the address
alone into the parameter. `promote.sh` and `k8s:preflight-cutover` require four
decimal octets from 0 to 255 without leading zeros, no port or CIDR suffix, and
refuse `0.0.0.0` and the untouched example value. A wrong address leaves the
tailnet pod without its state. `promote.sh` holds `DATABASE_ADDRESS` to the same
rule.
`<POD_CIDR>` in `AUTH_TRUSTED_PROXIES` is safe only together with `web-ingress`:
no pod other than the ingress controller can reach the app, so no other pod can
forge a forwarded address.

## 7. Backup and restore

**On `prod-1`** nothing in this directory makes a backup. One shared backup job
and its restore check run outside this repository for the managed PostgreSQL 17
server and are a required precondition before cutover writes
([Shared backup gate](#shared-backup-gate), §14). Requirements on that job:

- a login named by `DATABASE_BACKUP_ROLE` (or the job's dedicated read-only
  login) with `ALTER DEFAULT PRIVILEGES` for the migration role's objects (§8);
- a PostgreSQL 17 custom-format dump (`pg_dump --format=custom --no-owner
  --no-privileges`), encrypted with GPG AES-256, with a `.sha256` sidecar,
  stored outside the cluster and outside the database provider;
- an automatic restore check into an empty database that also passes on an
  empty, migrated database (exits `0` and `SELECT count(*) FROM
  public.__drizzle_migrations;` matches the source);
- a manual trigger (`k8s:preflight-cutover` refuses a dump older than 90
  minutes).

Forward restores (16 → 17) run through `database-shell.sh --restore`
(PostgreSQL 17 client); returning to the old Compose host uses
`docker-compose.pg17.yml` (§12).

A daily job loses up to a day of changes. That is weaker than the one hour of
NFR-9 and is the owner's decision (§13).

**Restore** into an **empty** database that the migration role owns, never over
live tables. Stop the writers first: suspend `taskoid-app` as in "Instant
rollback" (§12) and scale `taskoid-tailnet` to zero as well. Create an empty
database at the provider, put its name into both `DATABASE_URL`s, apply the
Secrets (§8), then:

```bash
(
  set -eu
  umask 077
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  sha256sum --check <file>.sha256
  gpg --output "$work/dump" --decrypt <file>
  ops/k8s/scripts/database-shell.sh --context <context> --restore < "$work/dump"
)
```

The default `psql` and `--restore` clients read a mounted connection URI and use
an owner-only libpq password file in the pod's memory-backed `/tmp`. Passwords
are absent from their arguments and environment. The helper requires a PostgreSQL
URI with a host and database; credentials in query options and passwords with
line breaks or NUL are refused. Custom commands find the mounted URI at
`$DATABASE_URL_FILE` instead of an exported `$DATABASE_URL`; keep credentials out
of their arguments and environment too.

`<file>` is the `.dump.gpg` file, in the current directory. Decrypting first matters: in a pipe a dump that GnuPG finds damaged at its end
would already be restored.

Then delete the finished Job `taskoid-migrate` with the command of §12. Flux
creates it again, and it checks the schema and grants the rights that the dump
does not carry; also re-apply `ALTER DEFAULT PRIVILEGES` (§8) because default
privileges belong to the new database, not the dump. Only then resume
`taskoid-app`. The dump must come from an instance with
`DATABASE_MIGRATIONS_SCHEMA=public`: one that holds the schema `drizzle` cannot
be restored where creating a schema is not allowed.

### In-cluster database (`test-1` only)

The rest of this section describes `base/data` and `base/drill`, which only the
`test-1` overlays use. An operator with a database inside the cluster can build
on them.

`CronJob/taskoid-postgres-backup` reuses [`ops/backup/backup.sh`](../backup/backup.sh):
a custom-format dump with compression, symmetric encryption with the passphrase
mounted as a file, verification by decrypting and listing the archive, and a
SHA-256 sidecar. Its wrapper enables `BACKUP_TABLE_COUNTS_SQL` with
[`table-counts.sql`](../backup/table-counts.sql): a read-only repeatable-read
transaction exports one PostgreSQL snapshot for both the source row counts and
`pg_dump --snapshot`. The `.dump.gpg.counts` sidecar contains only table names
and row counts, never row content. A second, separate non-root container uploads
the counts, checksum and finally the encrypted dump with `rclone copyto --immutable`,
so a new off-site dump is not visible before its metadata.

Count readiness and each server-side counting statement default to 60 seconds.
For a larger database, set `BACKUP_COUNTS_TIMEOUT_SECONDS` to a positive whole
number without leading zeros in the backup container's `env` under
`CronJob/taskoid-postgres-backup` (the committed manifest uses the script's
default). This is not a bucket credential or an application setting. PostgreSQL
`statement_timeout` also bounds count lock waits; the dump itself has a separate
10-second lock-acquisition limit. See the [backup timeout contract](../backup/README.md).

| Field | `ops/backup/cronjob.yaml` | Here |
| --- | --- | --- |
| Namespace | `taskoid-backup` | `taskoid` (same quota, simple policy to the database) |
| Images | tag-pinned | digest-pinned `postgres` 16 and `rclone` |
| PVC `taskoid-backups` | 20Gi | 2Gi, `prune: disabled` |
| Local retention | 14 days | 3 days; the bucket keeps 14 days hourly plus monthly copies |
| Database access | external `DATABASE_URL` | in-cluster service, role `taskoid_backup` |
| Pod labels | none | `taskoid/db-client: "true"`, `app.kubernetes.io/component: backup` |

Unchanged and required: schedule `7 * * * *`, `concurrencyPolicy: Forbid`,
`backoffLimit: 1`, `activeDeadlineSeconds: 2700`. The job fails when either the
dump or the upload fails. The bucket should have versioning or object lock, and
the upload key should be write-only where the provider allows it; bucket
retention is a lifecycle rule on the bucket, not something this job deletes.

#### Weekly restore verification

`CronJob/taskoid-restore-verify`, schedule `17 3 * * 0`, `backoffLimit: 0`,
**`activeDeadlineSeconds: 1800`**: a restore slower than the NFR-9 limit fails
the job. One pod, in order:

1. `fetch` (init, `rclone`): copies the newest off-site object, its checksum
   and its source row-count sidecar when present into an `emptyDir` with a read-only
   bucket key. A failed metadata lookup or download fails the job; only a confirmed
   absence selects the legacy checks.
2. `postgres` (native sidecar, digest-pinned PostgreSQL 16): an empty scratch
   database on `emptyDir`, listening on `127.0.0.1` only.
3. `restore` (init, PostgreSQL 16 client): [`restore.sh`](../backup/restore.sh)
   with `RESTORE_MODE=direct` and `RESTORE_CONFIRM` equal to the scratch database
   name. It refuses an unencrypted dump and a checksum mismatch, then runs
   [`table-counts.sql`](../backup/table-counts.sql) and fails on a missing or
   empty core table (`tenants`, `user`, `tenant_admins`, `projects`, `tasks`,
   `audit_events`), on a missing `members` table (it may be empty: a single
   owner has no members), or on a dump older than 2 hours. A newest audit row
   more than an hour older than the dump is logged as a quiet history. With a `.counts` sidecar,
   every restored table count must match the source snapshot, including `members`:
   a source with members cannot restore as empty. Missing, extra or mismatched
   tables and empty or malformed metadata fail. A backup from before this feature
   has no sidecar; the drill states that clearly and keeps the existing table and
   freshness checks rather than failing solely for the missing expectation.
   For both current and legacy backups, [`owner.sql`](base/drill/scripts/owner.sql)
   also requires every workspace to have an existing user with an `owner` grant
   and an enabled human actor matching both that user and workspace. An empty
   instance fails. A freshly bootstrapped owner needs no member row or password
   account to satisfy this check. The demo seed is deliberately not a passing
   recovery fixture: `globex` has only an `admin` grant and therefore fails this
   check. The drill does not promote that grant automatically; demo data must
   not stand in for proof that every production workspace's owner is recoverable.
4. `app-check` (main, the **current production app digest**): boots the app
   against the scratch database and requires `/api/health/ready` to answer 200,
   which proves the dump matches the schema the running release expects.

The job proves the real production artefact decrypts, restores and boots inside
the time budget and, for new backups, exact row-count parity with the source
snapshot. `pnpm run dr:drill` additionally compares CLI responses on a static
source. Move the scratch database to a PVC when a dump exceeds about 500 MB.

The **rehearsed** restore that SIL-2 asks for is the owner running
`scripts/restore.sh` once, timed, before go-live and then quarterly. It restores
through a local port-forward into the scratch database `taskoid_rehearsal` by
default and prints the elapsed time against the 30 minute limit:

```bash
PASSPHRASE_FILE=<file> RESTORE_CONFIRM=taskoid_rehearsal ops/k8s/scripts/restore.sh --context <context> --dump <file.dump.gpg>
```

A restore into the live database (`--database taskoid`) refuses to start until
`taskoid-app`, `taskoid-migrate` and `taskoid-data` are suspended in
`taskoid-gitops` with no reconciliation in progress, the
`taskoid-postgres-backup` CronJob is suspended, every Job has a terminal Complete/Failed condition (a Job waiting for its
first pod or a retry is refused),
and `taskoid-web` and `taskoid-tailnet` are scaled to zero. It waits at most
30 checks at 2-second intervals per workload for reported replicas to drain,
then the same for database-client pods (including terminating pods). Failed
reads refuse the restore. Do not run promotions, resume controllers or create
Jobs concurrently with this operation. Keep reconcilers and backups suspended
through the grants step; the script never resumes them. A suspended Flux
`ProgressingWithRetry` condition is a settled failure and is accepted; active
`Progressing` is refused. For a directly applied stack without Flux, explicitly
pass `--without-flux --namespace taskoid-rehearsal` (or a name with that prefix);
this bypass is refused in the production namespace. All other checks still run. The restore is followed by
`bootstrap-roles.sh --grants-only`, which hands the restored objects back to the
migration role and re-grants the app role.

## 8. Secret contract (names and keys only)

| Namespace / Secret | Keys | Consumer |
| --- | --- | --- |
| `taskoid` / `taskoid-app-env` | `BETTER_AUTH_SECRET`, `DATABASE_URL` (the role in `DATABASE_APP_ROLE`), `TOGETHER_OIDC_CLIENT_SECRET`, `TOKEN_PEPPERS`; optional `SENTRY_DSN` | `taskoid-web`; `DATABASE_URL` only for `taskoid-tailnet`; `TOGETHER_OIDC_CLIENT_SECRET` only for the migrate Job |
| `taskoid` / `taskoid-migrate-env` | `DATABASE_URL` (the role that owns the database) | migrate Job, `first-account.sh`, `database-shell.sh` |
| `taskoid` / `taskoid-registry` | `.dockerconfigjson` (read-only pull; optional for public images) | image pulls |
| `taskoid` / `taskoid-tailscale-auth` | `TS_AUTHKEY` | read-only file in the tailnet sidecar; its environment contains only the `file:` path |
| `taskoid` / `taskoid-tailscale-state` | managed by the sidecar; created empty by `create-secrets.sh --with-tailnet` | tailnet sidecar |
| `taskoid` / `taskoid-web-tls` | managed by cert-manager | Traefik |
| `taskoid-gitops` / `taskoid-git` | `identity`, `identity.pub`, `known_hosts` (read-only deploy key) | Flux source |
| `taskoid-gitops` / `taskoid-release-signers` | `owner.asc`: public keys of the allowed commit signers | Flux verification |

**Option A, recommended (matches how the cluster is operated today):** the owner
creates every Secret from the password manager seat with
`scripts/create-secrets.sh`. The script holds item references and key names
only, reads each value through the password manager CLI, and pipes it to
`kubectl` on stdin; no value is written to disk or passed as an argument.
Nothing secret enters git, the reconciler cannot read Secrets, and Flux never
prunes what it did not apply.

```bash
ops/k8s/scripts/create-secrets.sh --list
TASKOID_OP_VAULT=<vault> ops/k8s/scripts/create-secrets.sh --context <context>
```

`--list` prints the contract and reads nothing. With `--own-accounts` both commands
leave `TOGETHER_OIDC_CLIENT_SECRET` out, for `--auth-stage own-accounts`. Each value lives at
`op://<vault>/<prefix>.<namespace>.<secret>/<key>` with the prefix `prod-1`
unless `TASKOID_OP_ITEM_PREFIX` says otherwise. `--only <namespace>/<secret>`
re-applies one Secret after a rotation. It rewrites every managed key of that
Secret, not only the rotated one. When the image package is public, the
`taskoid-registry` item is optional during a full run (`create-secrets.sh` skips
it with a message and still creates the `taskoid-gitops` Secrets;
`--only taskoid/taskoid-registry` still requires the item). `TASKOID_APP_ENV_OPTIONAL_KEYS=SENTRY_DSN`
adds the one optional key of `taskoid-app-env`; any other name is refused. Both
variables, and `TASKOID_OP_ITEM_PREFIX` if you use it, hold for one command
only: repeat them on every run, or the optional key is dropped.
`TOKEN_PEPPERS` is required because `OAUTH_SERVER=on` refuses to boot without
it, and the migrate Job reads the client secret from `taskoid-app-env` through a
single key reference, so a rotation touches one Secret. `TOKEN_PEPPERS` is a
comma-separated list of `<version>:<secret>` entries: unique decimal versions
1–9999 without leading zeros, and secrets of 32–512 printable ASCII characters
without spaces or commas. The highest version is current; the server refuses an
invalid list.

**Option B, SOPS with age:** ciphertext lives in the production repository and
each Kustomization gains `decryption: { provider: sops, secretRef: { name: sops-age } }`.
It adds a decryption key inside the cluster and requires the reconciler to write
Secrets. Choose it only if git-tracked, reviewable secret changes matter more
than that extra reach. `.sops.yaml` would use `encrypted_regex: ^(data|stringData)$`
and one age recipient per owner seat.

| Secret | Rotation | Effect |
| --- | --- | --- |
| `TOGETHER_OIDC_CLIENT_SECRET` | before day 75 of 90; rotate at the identity provider, update the Secret, restart `taskoid-web` | new logins fail for the minutes in between; sessions survive |
| `BETTER_AUTH_SECRET` | on incident | signs everyone out |
| database role passwords | yearly or on incident; change the password at the provider, update the `DATABASE_URL`, restart the app pods | no database access between the two changes |
| `TOKEN_PEPPERS` | versioned: add a higher version, restart `taskoid-web`, drop an old version only after the tokens it hashed have expired (`TOKEN_MAX_DAYS`) | none while the old version stays |

### Database roles

The provider creates three logins, each with its own password:

| Login | Rights set at the provider | Used by |
| --- | --- | --- |
| owner | administrator of the Taskoid database only | migrate Job, `first-account.sh`, `database-shell.sh` |
| `DATABASE_APP_ROLE` | read and write on the Taskoid database only | app pods |
| `DATABASE_BACKUP_ROLE` | read only | the shared backup job |

After the migrations the migrate Job grants the last two exactly what they need
in the schema `public`: data access without DDL and without writes to the
migration ledger, and read access. A provider's own grants may be wider; the Job
adds rights and removes only the app role's writes to the ledger. A role that
does not exist fails the Job.

The migrate Job grants `SELECT` on existing tables and sequences, not default
privileges. Unless the provider grants `pg_read_all_data` to the shared backup
login, run once as the migration (owner) role (via `database-shell.sh`) so
objects created by later migrations stay readable:

```sql
ALTER DEFAULT PRIVILEGES FOR ROLE <owner_role> IN SCHEMA public
  GRANT SELECT ON TABLES TO <backup_role>;
ALTER DEFAULT PRIVILEGES FOR ROLE <owner_role> IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO <backup_role>;
```

Default privileges are per-database and are not carried by a `--no-privileges`
dump, so re-run both statements after restoring into a new database. The backup
login also needs `CONNECT` on the database and `USAGE` on `public`.

`scripts/bootstrap-roles.sh` creates the roles of the in-cluster database.

## 9. Image supply chain and promotion

1. `release-image.yml` runs when `ci` or `selfhost` completes on `main`. It
   builds the image only if the tested commit was still the tip of `main` when
   the run was triggered and its `check`, `smoke`, `e2e` and `docker-smoke` are
   green; a merge that lands after the trigger does not stop the run. It pushes
   the image to `ghcr.io/coderoadpl/taskoid` and publishes the **digest** with a
   provenance attestation. The commit SHA is baked into the image. A commit that
   already has an image is never rebuilt: the run verifies its attestation and
   reports the same digest, or fails. To check a digest:

   ```bash
   gh attestation verify oci://ghcr.io/coderoadpl/taskoid@sha256:<digest> --repo coderoadpl/taskoid --signer-workflow coderoadpl/taskoid/.github/workflows/release-image.yml --source-digest <commit>
   ```
2. The agent posts a release candidate: commit SHA, image digest, links to the
   green checks, and the migration list since the last promotion.
3. The owner runs `promote.sh` inside a clone of the production repository. The
   clone must be on `main`, level with `origin` and clean: the script replaces
   the directories `clusters/prod-1/taskoid/{data,migrate,app}` as a whole,
   so uncommitted changes in them are refused. If signing fails after rendering,
   use a fresh clean clone before retrying. Run exactly one of the two commands.

   With the tailnet listener:

   ```bash
   <taskoid checkout>/ops/k8s/scripts/promote.sh --digest sha256:<digest> --sha <commit> --params <params file> --auth-stage cutover --with-tailnet
   ```

   Without a tailnet listener (explicitly remove an existing one with
   `--without-tailnet`, §6):

   ```bash
   <taskoid checkout>/ops/k8s/scripts/promote.sh --digest sha256:<digest> --sha <commit> --params <params file> --auth-stage cutover
   ```

   It renders the `prod-1` overlay with that digest for the app, the migrate Job
   refuses an unset placeholder or a rendered Secret, makes one
   signed commit and pushes it. It always prints the full production commit id.
   `--no-push` stops before the push. A failed push is reported as not confirmed,
   because the remote may have accepted the commit before the connection broke:
   read `main` of the production repository and the live state before you assume
   that the app is stopped. After a network error run the same command again: it
   pushes the commit only if `main` does not have it yet and its signature
   verifies in the clone. When the push is rejected or the script refuses the
   clone (another branch, other local commits, behind `origin`), make a fresh
   clone of `main` and run the command there. The script never force-pushes.
   `--auth-stage` is required and names the app and migrate overlays:
   `baseline` renders `app` (web stopped, `OAUTH_SERVER` off) and `migrate`
   (migrations only), `cutover` renders `app-cutover` (web running,
   `OAUTH_SERVER=on`) and `migrate-cutover` (migrations, then
   `db:link-owner`). Both carry the together-only sign-in settings. The third
   stage, `own-accounts`, renders `app-own-accounts` (web running, registration
   closed, no mail, `OAUTH_SERVER=on`) and `migrate-own-accounts` (migrations
   only); with `--stopped` the web app has zero replicas. It needs no `TOGETHER_*`,
   `OWNER_*`, `TAILNET_*` or `TAILSCALE_*` parameter and refuses
   `--with-tailnet`; moving from a tailnet baseline to `own-accounts` requires
   `--without-tailnet` to remove the existing listener explicitly. `cutover`
   refuses a missing or placeholder `OWNER_SUBJECT`, because `db:link-owner`
   pins the subject for good. Every stage refuses a parameter file that sets
   any key twice, before anything is rendered. The commit message records the
   stage. When the listener is in use, run
   `pnpm --dir <taskoid checkout> run k8s:rollback-drill -- --expect-tailnet <production clone>/clusters/prod-1/taskoid/app`
   after promotion; it fails if the promoted directory has no readable, non-empty
   `tailnet.yaml`. Without this option the drill compares only the web stages.
4. Flux verifies the signature and reconciles data, migrate, app.
5. Verification without cluster access: `/api/health` shows the promoted SHA,
   `/api/health/ready` answers 200.
6. Rollback of a bad release: `promote.sh` with the previous digest and SHA and
   the same `--auth-stage` and `--with-tailnet` choice. Migrations are
   expand-only within a release, so the previous image runs on the newer schema.
   Rolling back the sign-in cutover itself is §12.

## 10. Observability and alerts

- Logs go to stdout as structured JSON; the owner reads them with the cluster's
  read-only seat. `OTEL_*` and `SENTRY_DSN` stay optional.
- Minimum alert set: an outside probe on `/api/health/ready`; a failed or
  missing run of the shared backup job or its restore check (§7); the log
  events `auth.upstream.client_rejected` and `auth.upstream.denied`; a calendar
  entry for the client secret at day 75.
- `scripts/readback.sh --context <context>` prints, read-only: Kustomization
  revisions and readiness, pod image digests, the migrate Job and the
  certificate expiry.

## 11. Rehearsal on `test-1` (agent, before any owner step)

The rehearsals below ran before `prod-1` moved to a managed database: their
`taskoid-data`, backup and `taskoid-drill` rows describe the in-cluster database.
The path to a managed database is covered by
`server/adapters/db/managed-database.integration.test.ts` (roles without
superuser and without the right to create a schema), not yet by a rehearsal.

**Run in part on 2026-12-25** with commit `9a0e427`, on k3s v1.37.2+k3s1, under
Pod Security `restricted`. The `data`, `migrate` and `app` overlays of `prod-1`
were rendered and applied by hand with synthetic data. The image was built from
that commit and served by a stand-in registry, because no release image is
published yet. `9a0e427` does not contain `first-account.sh`: its two rows below
used the same image with the compiled first-account files of `a415030` added,
and the script as of `a415030`. Later changes to the script are covered by its
tests only. The namespaces are removed.

| Proved | Result |
| --- | --- |
| Empty namespace to an answering app, 36 migrations | 77 s |
| Backup Job: encrypted dump and checksum | 17 s |
| Namespace destroyed and recreated, dump restored, migrations run, app answers | 95 s after the old namespace was gone; `restore.sh` alone 26 s (limit 30 minutes) |
| Source and restored copy compared | equal row counts in all 42 tables; one task with its comments and the audit list byte-identical; sign-in with the old password and a new write work |
| Two migrate Jobs in parallel | both succeed |
| `first-account.sh` on an empty database | account and workspace created; a second run changes nothing; another email, and a database with other accounts, are refused |
| `tailscale-single-owner` with the printed ids, inside the pod, with a simulated Serve header | the owner reads and writes, a registered agent writes, another login gets `401`, password sign-up answers `404` |

Not proved, and waiting for the published release image: its attestation and the
pull through `taskoid-registry`. Not proved for other reasons: the off-site
upload and `taskoid-restore-verify` (no throwaway bucket), the real `tailscaled`
sidecar, and sign-in in a browser. Flux was rehearsed separately, below.

**Flux rehearsal, stopped early on 2026-12-25** with commit `05355fe`, Flux
v2.10.0 and a throwaway production repository on the same cluster:

| Step | Result |
| --- | --- |
| `create-secrets.sh`, the three bootstrap stages, `promote.sh --auth-stage baseline` | run as written |
| Flux verifies the signed promotion commit | yes, with the key from `taskoid-release-signers` |
| `taskoid-data` | failed at first: the reconciler could not list pods, and the unused backup volume blocked readiness. Ready with both fixed (§5) |
| `bootstrap-roles.sh` | roles and grants in place |
| `taskoid-migrate` | the Job was created; the API server stopped answering before it finished |
| `first-account.sh` during that outage | exit 1 with the `kubectl` connection error, nothing created |

The node stalled under memory pressure, so the rehearsal ended there.

**Flux rehearsal to the end on 2026-12-25** in a disposable virtual machine: one
node, 3 vCPU, 5 GiB without swap, Ubuntu 26.04 with kernel `7.0.0-28-generic`,
k3s v1.37.2+k3s1 and Flux v2.10.0. Scripts and manifests at `36d86ef`, a
throwaway signed production repository, and two images built from `57bd08c`
(36 migrations) and `05355fe` (37 migrations). The images were assembled with
the build steps of the `Dockerfile` but without Docker:

| Step | Result |
| --- | --- |
| Secrets, the three bootstrap stages, first `promote.sh --auth-stage baseline` | all four `Kustomization` objects ready, `taskoid-migrate` finished |
| `first-account.sh` | account and workspace created; a second run changes nothing |
| Promotion with `--with-tailnet` | ready, with a stand-in for `tailscaled`; one task written through the app in that pod |
| Second promotion to the second image | the new migration ran and all four were ready about 2 minutes after the push; the task is still there |
| Cutover | owner linked, web at 1 replica, public health `200` |
| Instant rollback | the public host answers `503` after 2 s |
| `rollback-cutover.sh` | done in 109 s: stage `baseline`, 0 web replicas, `OAUTH_SERVER` off, the task is still there |
| The script stopped with `SIGTERM` while it waited for `taskoid-migrate` | it suspends `taskoid-app` and confirms 0 replicas; the public host stays at `503` |
| The script killed with `SIGKILL` during the resume | 0 web replicas and `503`; started again, it refuses to run until the instant rollback is repeated, then finishes |
| `flux resume` right after a push | reported success for the previous commit; the new one was fetched about 45 s later (§12) |
| `taskoid-migrate` made to fail | the Job stays failed after its cause is gone: a repeated `promote.sh`, `flux reconcile` and `rollback-cutover.sh` do not run it again. 29 s after `kubectl delete job` the new Job was finished, and the waiting rollback went on (§12) |
| Pod with the labels of `taskoid-tailnet` to the cluster's API server | blocked at `36d86ef`; open after a promotion with the new rule of `tailnet-egress` (§6), while another address stays blocked |
| `flux resume` of a migration that takes longer than 5 minutes | exit 1 with `context deadline exceeded` while the Job still ran, hence `--timeout=12m` (§12) |

Not proved there, because the machine had no internet access: the pull of the
private image through `taskoid-registry` (images were imported by digest), the
image attestation, the real `tailscaled`, a public certificate, the off-site
backup upload and the `taskoid-drill` restore. The issuer was an example address,
so nobody signed in.

On 2026-12-24 the web Deployment of `overlays/test-1/stack` ran with the mock
issuer and a stand-in for the app process. The product's OIDC adapter, run inside
the `app` container, completed the code flow against the issuer.

The full procedure:

1. `overlays/test-1/generate-throwaway-secrets.sh` creates random throwaway
   Secrets in `taskoid-rehearsal` and `taskoid-rehearsal-drill` (it refuses any
   other namespace and needs `KUBECONFIG` set explicitly). The storage keys for
   a throwaway bucket and the pull secret `taskoid-registry` are added by hand.
2. Apply `overlays/test-1/stack` (database, migrate Job, app behind a path
   ingress on Traefik's `web` entrypoint, where Tailscale Serve forwards after it
   terminates TLS) and `overlays/test-1/drill` with example parameters. The
   stack sets the issuer URL itself: `https://<TASKOID_HOST>/<REHEARSAL_PATH>-issuer`.
3. Run the sign-in end to end, then the negative cases through the mock issuer's
   fault switches (below). The browser half is blocked until the callback URL is
   routable (§14).
4. Run a backup, the restore verification and the migrate Job twice in parallel
   (advisory lock).
5. Run the tailnet pod and prove an agent write appears in the web live stream.
6. Record the evidence (commands, run ids, timings) in the PR and remove the
   namespaces.

**Mock issuer.** `overlays/test-1/stack` runs `scripts/mock-oidc-issuer.ts`
behind `mock-issuer.mjs` as a second container of the web pod. The app accepts
one https issuer origin for the browser and for its own requests, but a pod on
`test-1` cannot reach the tailnet address: the cluster's load balancer answers
there with Traefik's default certificate. The pod therefore resolves
`<TASKOID_HOST>` to its own loopback, where the sidecar serves TLS with a
self-signed certificate from cert-manager that only this pod trusts. The browser
reaches the same issuer through its own Ingress. The issuer signs in whoever
opens it as the configured owner, so the namespace holds throwaway data only.

The control listener is bound to the pod's loopback and is reachable only with
`kubectl port-forward`, which stays in the foreground:

```bash
kubectl --context <context> -n taskoid-rehearsal port-forward deploy/taskoid-web 8081:8081
```

In a second terminal, each write replaces the previous state, and `{}` resets it:

```bash
curl -X PUT http://127.0.0.1:8081/state -d '{"subject":"someone-else"}'
curl -X PUT http://127.0.0.1:8081/state -d '{"faults":{"tokenError":"invalid_grant"}}'
curl -X PUT http://127.0.0.1:8081/state -d '{"claims":{"aud":"another-client"}}'
curl -X PUT http://127.0.0.1:8081/state -d '{"rotateSigningKey":true}'
```

`faults` takes the fields of `MockIssuerFaults` in `scripts/mock-oidc-issuer.ts`,
except the function `claims`, which the top-level `claims` object replaces.

## 12. Cutover (owner-only steps are marked)

The cutover follows ADR-0022 stage 1: the public web app runs
`TASKOID_AUTH_MODE=better-auth` with `SIGN_IN_POLICY=together-only` and
`OAUTH_SERVER=on`, and agents stay on the tailnet listener. Two overlays carry
the two states, so the cutover and the rollback are each one promotion:

- `app` and `migrate` (`--auth-stage baseline`): `taskoid-web` at zero
  replicas, `OAUTH_SERVER` off, and a migrate Job that runs the migrations
  only. This is the rollback target.
- `app-cutover` and `migrate-cutover` (`--auth-stage cutover`): `taskoid-web`
  at one replica with `OAUTH_SERVER=on`, and a migrate Job that runs
  `db:link-owner` (`server/adapters/db/link-owner.js`) after the migrations.

Both render the same together-only sign-in settings. The owner link is
permanent: a second link is refused with `conflict/owner_linked`. So
`OWNER_SUBJECT` may hold a placeholder only while the baseline is promoted;
`promote.sh --auth-stage cutover` and the preflight both refuse a value that
is empty or contains a placeholder word (`example`, `placeholder`, `pending`,
`todo`, `tbd`, `changeme`, `unknown` and the like).

Three read-only commands frame the cutover; none of them changes the cluster:

- `pnpm run k8s:preflight-cutover -- --params <file> --backup <file.dump.gpg> [--context <context>]`
  checks the parameters (a placeholder `OWNER_SUBJECT` fails; a key set twice
  fails the run before any other check), renders
  `app-cutover` and both migrate Jobs (sign-in settings, no
  `tailscale-single-owner`, no plain secrets, hardened pods, the owner link
  step only in `migrate-cutover`, with the parameter file's subject), reads the issuer's discovery document and JWKS over HTTPS,
  compares `create-secrets.sh` with the required keys (and, with `--context`,
  the key names in the cluster), and refuses a backup older than 90 minutes or
  without a matching `.sha256`.
- `pnpm run k8s:verify-cutover -- --base-url https://<TASKOID_HOST> [--expect-sha <commit>]`
  checks health and the promoted SHA, `/api/config` reporting together-only,
  the authorization server and protected-resource metadata, a `401` with
  `resource_metadata` from `/mcp`, a `401` from `GET /api/v1/me` (its challenge,
  when present, must name the same metadata), a `401` for requests carrying
  spoofed Tailscale and proxy headers, and a `404` from password sign-in.
- `pnpm run k8s:rollback-drill -- [--expect-tailnet <production clone>/clusters/prod-1/taskoid/app] [--probe https://<TASKOID_HOST>]` renders
  both stages, proves they differ only in the web replica count,
  `OAUTH_SERVER` and the stage annotation, prints the rollback commands and,
  with `--expect-tailnet`, requires a readable, non-empty `tailnet.yaml` in the
  promoted app directory. Use it whenever the listener is in use, including
  after a durable rollback; without it the drill does not inspect that directory.
  With `--probe`, it confirms the web app no longer serves. The probe passes only
  on the ingress's own no-backend answer: Traefik's `503` (its
  `allowEmptyServices` default) or a `502`, without the app's `X-Request-Id`
  header and not JSON. A DNS, TLS, connection or timeout error, a redirect,
  `200`, `401`, `403`, `404` or an app error fails it.

`SMOKE_MODE=attest BASE_URL=https://<TASKOID_HOST> pnpm run smoke:remote` is the
routine check after any later promotion of the web app. The default mode of
`smoke:remote` signs in with a password, which a together-only instance refuses.
The attest mode reads no credentials and never calls a sign-in route: it checks
health, `/api/config` reporting together-only, and a `401` from
`GET /api/v1/me` and `POST /mcp`, with and without spoofed identity headers.
Liveness and readiness must report the same commit and version, and both are
compared with `EXPECTED_SHA` and `EXPECTED_VERSION` when set, so a rollout that
still answers from an old pod fails when either probe reaches that pod. Unlike
`k8s:verify-cutover` it also passes with `OAUTH_SERVER` off. Health does not
report the image digest; the attestation (§9) ties the digest to the commit.

**The stage `own-accounts`** serves the public web app with Taskoid's own
accounts ([ADR-0023](../../docs/decisions/0023-closed-registration.md)):
`SIGN_IN_POLICY=closed-registration`, `TENANT_CREATION=closed`,
`EMAIL_TRANSPORT=none` and `OAUTH_SERVER=on`, without a `TOGETHER_OIDC_*` key and
without a tailnet listener. All three commands above take
`--auth-stage own-accounts`:

- the preflight then ignores the issuer, `TOGETHER_*`, `OWNER_*` and tailnet
  parameters, checks the rendered sign-in settings of this stage, and accepts a
  missing `--backup`, which is right only for an empty database;
- the verification sends one wrong password and expects `401`, expects `404` from
  sign-up, magic link and mailed reset, and then guesses until it gets `429`. It
  uses an address that has no account. Your own address then waits about 10
  seconds before the next sign-in;
- the drill compares `app-own-accounts` with `app-own-accounts-stopped`.

For the attest-only smoke add `EXPECTED_SIGN_IN_POLICY=closed-registration`.

Preconditions: nothing in §14 is missing, the `test-1` rehearsal is recorded,
the promoted release includes `docker-compose.pg17.yml` and the updated
`ops/backup/restore.sh` (so the old host has the way-back tools at the cluster
commit), the [Shared backup gate](#shared-backup-gate) passes before any real
write, and the identity provider's issuer is live (not needed for "Empty start"
below).

### Shared backup gate

Complete and record these four checks before any live writes land on the cluster
(normal cutover: checks 1–3 at step 8 before the step-10 restore and check 4 in
step 10 before step 13; tailnet-only: checks 1–4 after E3 / before E4;
`own-accounts`: checks 1–4 after P4 / before P5):

1. Record `SHOW server_version;` on the managed server via `database-shell.sh`
   (and on the old host when migrating existing data).
2. Confirm the shared backup job and its restore check are running and include
   the Taskoid database (§7, §14).
3. Apply the backup login's `ALTER DEFAULT PRIVILEGES` (§8) via
   `database-shell.sh` unless the provider grants `pg_read_all_data`.
4. Run one backup and one restore check through the shared job to completion
   (on an empty, migrated database the restore check must exit `0` and its
   `public.__drizzle_migrations` count must match the source) and record:
   backup run id, restore check run id and duration (limit 30 min), artifact
   name and SHA-256, and `SHOW server_version;`.

**Where the commands run.** `<context>` is the kube context of the production
cluster; pass it to every `kubectl` and `flux` command, because the current
context may point elsewhere. `promote.sh` and `rollback-cutover.sh` run inside a
clean clone of the production repository, called by the path
`<taskoid checkout>/ops/k8s/scripts/…`. Every other command runs in the root of
the Taskoid checkout. "Resume X" below means
`flux --context <context> resume kustomization X -n taskoid-gitops --timeout=12m`;
the default of 5 minutes ends before the 10 minutes a migration may take. When a
command fails, stop there: do not run the next one.

**A resume proves nothing about the commit.** Flux reads the repository once a
minute, so a resume right after `promote.sh` can report success for the previous
commit. After every promotion run
`ops/k8s/scripts/readback.sh --context <context>` until each resumed
Kustomization shows `READY` `True` and `REVISION` `main@sha1:<commit>`, where
`<commit>` is the one `promote.sh` printed. A promotion takes about two minutes;
until then `taskoid-migrate` and `taskoid-app` may show `False`
with a dependency that is "not ready" or "not up to date".

**When `taskoid-migrate` fails**, Flux does not run the failed Job again, and
`promote.sh` with the same input answers `nothing to commit or push`. Read the
log and remove the cause. Before deleting anything, confirm that the Job query
prints `True active=` or `True active=0` (the `Failed` condition is true and the
active count is empty or zero), and no migration pod is Pending, Running or
Terminating:

```bash
kubectl --context <context> -n taskoid logs job/taskoid-migrate
kubectl --context <context> -n taskoid get job taskoid-migrate -o jsonpath='{.status.conditions[?(@.type=="Failed")].status}{" active="}{.status.active}{"\n"}'
kubectl --context <context> -n taskoid get pods -l batch.kubernetes.io/job-name=taskoid-migrate
```

Only after those checks, delete the failed Job; Flux creates it again:

```bash
kubectl --context <context> -n taskoid delete job taskoid-migrate
```

`rollback-cutover.sh` with unchanged input waits at `taskoid-migrate` for the
same reason. While it is still waiting, make the same checks and delete the
failed Job from a second terminal. Its wait is limited as described below;
if it has already ended, run `ops/k8s/scripts/readback.sh --context <context>`
and then the same rollback command again, not a manual resume of `taskoid-app`.

| # | Who | Step |
| --- | --- | --- |
| 1 | **Owner** | Confirm the decisions of §13 |
| 2 | **Owner** | DNS record for `<TASKOID_HOST>`; `kubectl --context <context> apply -f ops/k8s/bootstrap/prod-1/stage-1-namespaces.yaml` (namespaces from the cluster template) |
| 3 | **Owner** | At the identity provider, register the sign-in client with the single return address `https://<TASKOID_HOST>/api/auth/together/callback` (PKCE S256, `client_secret_basic`) and activate it. The secret goes straight into the password manager |
| 4 | **Owner** | Fill the parameters file: `KUBE_API_ADDRESS` from the command in §6, `TOGETHER_ISSUER_URL`, `TOGETHER_CLIENT_ID`, `OWNER_USER_ID` (today's `TASKOID_TAILSCALE_OWNER_USER_ID`), `OWNER_WORKSPACE_ID`, and `OWNER_SUBJECT` when the identity provider shows it. Otherwise keep the example subject until step 11; only the baseline accepts it |
| 5 | **Owner** | At the database provider, create an empty database and the three logins of §8, allow the public address of the cluster, and fill the `DATABASE_*` parameters (§6). Then run `TASKOID_OP_VAULT=<vault> ops/k8s/scripts/create-secrets.sh --context <context>` from the password manager seat; it reads `TOGETHER_OIDC_CLIENT_SECRET` and `TOKEN_PEPPERS` among the keys of §8 |
| 6 | **Owner** | Copy `ops/k8s/bootstrap/prod-1/stage-3-gitops.yaml` to a file outside the Taskoid checkout and fill `<PRODUCTION_REPO_SSH_URL>` in the copy; do the same with `stage-2-rbac-network.yaml` and `<DATABASE_HOST>`: `promote.sh` refuses a checkout with an edited file. Then `kubectl --context <context> apply -f <filled stage-2 copy>` and `kubectl --context <context> apply -f <filled stage-3 copy>` (GitOps objects, suspended) |
| 7 | Agent | Post the release candidate: commit SHA, image digest, green checks, migration list |
| 8 | **Owner** | `<taskoid checkout>/ops/k8s/scripts/promote.sh --digest … --sha … --params … --auth-stage baseline`; resume `taskoid-data`. Now that `database-shell.sh` can connect, complete checks 1–3 of the [Shared backup gate](#shared-backup-gate) (including `ALTER DEFAULT PRIVILEGES`, §8) on the empty target database before step 9 |
| 9 | **Owner** | Before anything stops, record `SHOW server_version;` on the old host and run `SELECT to_regclass('public.__drizzle_migrations'), array(SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public', 'information_schema'))` in the source database. Continue only when it prints `__drizzle_migrations` and `{}`. Then freeze writes (stop the old listener), take a final encrypted backup with `ops/backup/backup.sh` and keep it with its `.sha256` in a dedicated pre-cutover directory that is never overwritten |
| 10 | **Owner** | Restore that backup with the restore command of §7, compare `ops/backup/table-counts.sql` with the source, and complete check 4 of the [Shared backup gate](#shared-backup-gate) on the restored database before step 13 opens live writes |
| 11 | **Owner** | Enrolment, only when `OWNER_SUBJECT` is still a placeholder: resume `taskoid-migrate` and `taskoid-app` (baseline, migrations only, nothing linked). When `ops/k8s/scripts/readback.sh --context <context>` shows `taskoid-app` ready at the commit that `promote.sh` printed, run `flux --context <context> suspend kustomization taskoid-app -n taskoid-gitops` and `kubectl --context <context> -n taskoid scale deployment taskoid-web --replicas=1`. Sign in once and copy the subject from the denial page. Run `kubectl --context <context> -n taskoid scale deployment taskoid-web --replicas=0`, resume `taskoid-app`, and set the copied value as `OWNER_SUBJECT` |
| 12 | **Owner** | `pnpm run k8s:preflight-cutover -- --params <file> --backup <step-9 dump> --context <context>`; continue only on `PASS` |
| 13 | **Owner** | `<taskoid checkout>/ops/k8s/scripts/promote.sh --digest … --sha … --params … --auth-stage cutover`, with `--with-tailnet` when the tailnet listener already runs; resume `taskoid-migrate` and `taskoid-app` in that order and compare the commit with `readback.sh` as described above. The migrate Job runs the migrations, then `db:link-owner` with the real subject |
| 14 | Agent | `pnpm run k8s:verify-cutover -- --base-url https://<TASKOID_HOST> --expect-sha <commit>`; post the output |
| 15 | **Owner** | Sign in; confirm the workspace, projects and audit history are the same as before; confirm a second account is denied |
| 16 | **Owner** | Start the shared backup job and its restore check once (§7), confirm that both name the Taskoid database, and record the restore time (limit 30 minutes). Calendar: client secret rotation at day 75, `TOKEN_PEPPERS` rotation, quarterly timed restore. Optional: `TASKOID_OP_VAULT=<vault> ops/k8s/scripts/create-secrets.sh --context <context> --with-tailnet`, then `<taskoid checkout>/ops/k8s/scripts/promote.sh --digest … --sha … --params … --auth-stage cutover --with-tailnet`; agents switch their origin to the new tailnet name and an agent write shows up live in the web app |

**Empty start, tailnet only (no data to move, no Together yet).** It replaces
steps 3, 4 and 9 to 15. The public web app stays at zero replicas throughout.

| # | Who | Step |
| --- | --- | --- |
| E1 | **Owner**, agent | Steps 1, 2, 5 and 6, and the agent's step 7: E3 and E5 need its digest and commit. `TOGETHER_OIDC_CLIENT_SECRET` must exist even now: the migrate Job references the key. Use a random value until the client is registered. The secrets command is `TASKOID_OP_VAULT=<vault> ops/k8s/scripts/create-secrets.sh --context <context> --with-tailnet` |
| E2 | **Owner** | Fill the parameters file. `TAILNET_HOST` is a `.ts.net` name and `TAILSCALE_TAGGED_AGENTS` holds at least one entry, otherwise the app refuses to start. `KUBE_API_ADDRESS` comes from the command in §6. Keep the example `TOGETHER_ISSUER_URL`, `TOGETHER_CLIENT_ID`, `OWNER_SUBJECT`, `OWNER_USER_ID` and `OWNER_WORKSPACE_ID`: `promote.sh` refuses an empty or missing value |
| E3 | **Owner** | `<taskoid checkout>/ops/k8s/scripts/promote.sh --digest … --sha … --params … --auth-stage baseline`, without `--with-tailnet`. Resume `taskoid-data`, then `taskoid-migrate`. Pass the [Shared backup gate](#shared-backup-gate) on the empty, migrated database before running E4 |
| E4 | **Owner** | `ops/k8s/scripts/first-account.sh --context <context> --email <email> --name <name>`. It creates one account with its workspace in the image of the finished migrate Job and prints the values for `OWNER_USER_ID` (as `TASKOID_TAILSCALE_OWNER_USER_ID`) and `OWNER_WORKSPACE_ID` (as `TASKOID_TAILSCALE_WORKSPACE_ID`). The account has no password, so there is no secret to store. A second run with the same email prints the same ids; any other existing account stops it |
| E5 | **Owner** | Put the two ids into the parameters file, run `<taskoid checkout>/ops/k8s/scripts/promote.sh --digest … --sha … --params … --auth-stage baseline --with-tailnet`, resume `taskoid-app` and compare the commit with `readback.sh` as described above. Keep `--with-tailnet` in every later promotion |
| E6 | **Owner** | Register each agent with the SQL in [`docs/tailscale-single-owner.md`](../../docs/tailscale-single-owner.md), saved to a file: `ops/k8s/scripts/database-shell.sh --context <context> < <file.sql>`. `first-account.sh` prints the `tenant_id` it needs |
| E7 | **Owner** | Once the first task exists, do step 16 without its optional part |

**Together joins later.** Data and listener stay in place, so there is no freeze
and no restore. `db:link-owner` links the same account, so its workspace and
history stay.

| # | Who | Step |
| --- | --- | --- |
| T1 | **Owner** | Step 3. Put the real `TOGETHER_ISSUER_URL` and `TOGETHER_CLIENT_ID` into the parameters file; keep the two ids from E5 |
| T2 | **Owner** | Replace the random `TOGETHER_OIDC_CLIENT_SECRET` in the password manager with the real one, then `TASKOID_OP_VAULT=<vault> ops/k8s/scripts/create-secrets.sh --context <context> --only taskoid/taskoid-app-env`. It rewrites every managed key of that Secret, so add `TASKOID_APP_ENV_OPTIONAL_KEYS=SENTRY_DSN` in front if the instance uses `SENTRY_DSN` |
| T3 | **Owner** | `<taskoid checkout>/ops/k8s/scripts/promote.sh --digest … --sha … --params … --auth-stage baseline --with-tailnet`. The new parameters roll the pods, which then read the new secret |
| T4 | **Owner** | Wait until `ops/k8s/scripts/readback.sh --context <context>` shows `taskoid-app` with `READY` `True` and `REVISION` `main@sha1:<commit>`, where `<commit>` is the one `promote.sh` printed in T3. Suspending earlier would keep the old client settings. Then step 11 from its `flux … suspend` command, to read the real `OWNER_SUBJECT`: `taskoid-migrate` and `taskoid-app` are already resumed |
| T5 | **Owner** | Start the shared backup job by hand (§7). When it has finished, download the new dump and its `.sha256` from the off-site bucket and run step 12 with it. The preflight refuses a dump older than 90 minutes |
| T6 | **Owner** | `<taskoid checkout>/ops/k8s/scripts/promote.sh --digest … --sha … --params … --auth-stage cutover --with-tailnet`. Omitting the flag refuses promotion while a listener exists. The Kustomizations are already resumed |
| T7 | Agent, **owner** | Steps 14 and 15 |

**Empty start, public with own accounts (no data to move, no identity provider,
no tailnet).** It replaces steps 3, 4 and 8 to 16. Right after P4's
`taskoid-migrate` finishes and **before P5**, pass the
[Shared backup gate](#shared-backup-gate) on the empty, migrated database.

| # | Who | Step |
| --- | --- | --- |
| P1 | **Owner**, agent | Steps 1, 2, 5, 6 and the agent's step 7. The secrets command of step 5 is `TASKOID_OP_VAULT=<vault> ops/k8s/scripts/create-secrets.sh --context <context> --own-accounts`. It asks for no Together secret |
| P2 | **Owner** | Fill the parameters file: `TASKOID_HOST`, `POD_CIDR`, `KUBE_API_ADDRESS` from the command in §6, `CLUSTER_ISSUER` and the `DATABASE_*` values. Leave out every `TOGETHER_*`, `OWNER_*`, `TAILNET_*` and `TAILSCALE_*` line |
| P3 | **Owner** | `pnpm run k8s:preflight-cutover -- --auth-stage own-accounts --params <file> --context <context>`; continue only on `PASS` |
| P4 | **Owner** | `<taskoid checkout>/ops/k8s/scripts/promote.sh --digest … --sha … --params … --auth-stage own-accounts` (add `--without-tailnet` when moving from a tailnet baseline). Resume `taskoid-data`, `taskoid-migrate` and `taskoid-app` in that order and compare the commit with `readback.sh` as described above. The database has no account yet and nobody can create one from outside |
| P5 | **Owner** | `ops/k8s/scripts/first-account.sh --context <context> --email <email> --name <name> --host <TASKOID_HOST>`. It creates the account and its workspace and makes the web app open that workspace on this host. The account has no password yet |
| P6 | **Owner** | `ops/k8s/scripts/password-link.sh --context <context> --email <email>`. Open the printed link within 15 minutes and set a password that you use nowhere else. The link works once |
| P7 | **Owner** | Sign in at `https://<TASKOID_HOST>` and set up a passkey or an authenticator app in Settings at once. Keep the backup codes in the password manager |
| P8 | Agent | `pnpm run k8s:verify-cutover -- --auth-stage own-accounts --base-url https://<TASKOID_HOST> --expect-sha <commit>`; post the output |
| P9 | **Owner** | Check that the limiter sees real client addresses: right after P8 run `printf 'SELECT key FROM rate_limit;' \| ops/k8s/scripts/database-shell.sh --context <context>`. The keys must start with the public address P8 ran from. An address of a node, a pod or the load balancer means that all clients share one limit: make the load balancer keep the client address before you go on |
| P10 | **Owner** | Clients: in Settings create one API token per agent, with the agent under "Used by". The CLI takes it with `taskoid login`; remote MCP and the Apple app can also sign in through the OAuth server |
| P11 | **Owner** | Run the shared backup job and its restore check once more (§7) so the backup covers the owner account and tokens before regular data enters |

A forgotten password or a suspected takeover: run P6 again. It signs the account
out everywhere, but leaves API tokens, connected apps, passkeys and the second
factor in place. After a suspected takeover revoke unknown tokens, apps and
passkeys in Settings and set up the second factor again. When somebody else's
second factor or passkey keeps you out, or you lost your own, remove both and
then run P6:

```bash
printf 'BEGIN; DELETE FROM two_factor; DELETE FROM passkey; UPDATE "user" SET two_factor_enabled = false; DELETE FROM session; COMMIT;' |
  ops/k8s/scripts/database-shell.sh --context <context>
```

It clears them for every account, which is right only while the instance has one.

To stop the public app, use the instant rollback below, then make it durable with
`<taskoid checkout>/ops/k8s/scripts/rollback-cutover.sh --context <context> --digest sha256:<digest> --sha <commit> --params <params file> --own-accounts`.
It promotes this stage with `--stopped` instead of the baseline. To serve again,
repeat P4. An identity provider can join later: the account keeps its id, and
steps T1 to T7 link it, without `--with-tailnet`. They need the `TOGETHER_*` and
`OWNER_*` parameters and the Together secret.

**Instant rollback, at any step after 13.** Seconds, nothing to render:

```bash
flux --context <context> suspend kustomization taskoid-app -n taskoid-gitops &&
kubectl --context <context> -n taskoid scale deployment taskoid-web --replicas=0
```

If the first command fails, the second does not run and the public app may still
serve: fix the access and run both again. Suspending does not cancel a
reconciliation that is already in progress, so check the replicas again after it
settles before you treat writes as frozen.

Then make it durable and prove it, inside a clean clone of `main` of the
production repository. Before invoking `rollback-cutover.sh`, set
`KUBE_API_ADDRESS` from the command in §6 in any older parameters file that lacks
it or still holds the example value. Otherwise `promote.sh` refuses the file after
the rollback script has already stopped the public app. Run no other promotion
while a rollback is running. Run exactly one of the two commands. With the tailnet
listener, which keeps serving agents:

```bash
<taskoid checkout>/ops/k8s/scripts/rollback-cutover.sh --context <context> --digest sha256:<digest> --sha <commit> --params <params file> --with-tailnet
```

Without a tailnet listener (use `--without-tailnet` to explicitly remove an existing one):

```bash
<taskoid checkout>/ops/k8s/scripts/rollback-cutover.sh --context <context> --digest sha256:<digest> --sha <commit> --params <params file> --without-tailnet
```

The script scales `taskoid-web` to zero, promotes the baseline and keeps
`taskoid-app` suspended until `taskoid-data` and `taskoid-migrate` are ready at
the pushed commit, which Flux applies only after it has verified the signature.
It then resumes `taskoid-app`, waits for that commit and zero web replicas, and
probes `https://<TASKOID_HOST>` from outside. Each readiness or replica wait is
limited to 120 checks with 5 seconds between checks (about 10 minutes per wait,
plus command time, not a limit for the whole script). On the first failure, a
moved `main` included, it suspends the app and scales web to zero again; that
cleanup waits at most 24 checks with the same interval. It then prints the state
that it has just read:

- suspended with zero replicas, after a network error, a timeout or a failed
  probe: run the same command again;
- suspended with zero replicas, after a rejected push, a refused clone or a moved
  `main`: make a fresh clone of `main` and run the command there;
- unverified: run the instant rollback again first, then the same command.

Never resume `taskoid-app` by hand here: Flux would restore the public app. The
data, the actors and the audit history stay where they are. A bad release rolls
back through the previous digest (§9). There is no step without a way back while
the step-9 backup and the old host's PostgreSQL 16 volume are retained.

### Way back to the old host

PostgreSQL 16 `pg_restore` cannot read a PostgreSQL 17 custom-format dump
(`pg_restore: error: unsupported version (1.16) in file header`), and
downgrading to SQL fails on PostgreSQL 16 (`SET transaction_timeout = 0;`) and
is unsupported across majors. When returning after writes on a PostgreSQL 17
managed server, stack `docker-compose.pg17.yml` onto `docker-compose.prod.yml`
(`COMPOSE_FILE=docker-compose.prod.yml:docker-compose.pg17.yml`,
`RESTORE_PG_MAJOR=17`), which switches `postgres` and `backup` to `postgres:17`
(`BACKUP_PG_MAJOR=17`) on a fresh `pgdata_17` volume while keeping `pgdata`
(PostgreSQL 16) untouched.

#### Before any writes on the cluster

Only when **no** web or tailnet writes have landed on the cluster (if
`taskoid-tailnet` served agents from step 13, use "After writes on the cluster"
instead):

1. On the **operator workstation**, run step 1 below and `rollback-cutover.sh`
   from step 6 (`--without-tailnet` or `--own-accounts`) so the cluster stays
   stopped durably (never two live systems).
2. On the **old host**, keep `taskoid_pgdata` and the step-9 backup untouched,
   restart `docker-compose.prod.yml` (PostgreSQL 16), and move DNS for
   `<TASKOID_HOST>` back to the old host with zero data loss.

#### After writes on the cluster

Works from either a shared-job backup (§7) or a manual `backup.sh` dump: both
are PostgreSQL 17 custom-format GPG AES-256 artifacts with a `.sha256` sidecar
and require `docker-compose.pg17.yml` + `RESTORE_PG_MAJOR=17` (omit both if the
managed server ran PostgreSQL 16).

Rules: stop every cluster writer before dumping; check out the exact cluster
commit (which includes `docker-compose.pg17.yml`); never overwrite the step-9
backup; never run `docker compose down --volumes` (it deletes the active data
volume, and can delete the other one too: assume that neither `pgdata_17` nor
`pgdata` survives it); once `.env` sets `COMPOSE_FILE`, use plain `docker compose` (never
`-f docker-compose.prod.yml` alone, which starts PostgreSQL 16 on `pgdata`).

1. **Operator workstation — freeze all cluster writes** and confirm zero web or
   tailnet pods remain (`No resources found`):

   ```bash
   flux --context <context> suspend kustomization taskoid-app -n taskoid-gitops &&
   kubectl --context <context> -n taskoid scale deployment -l 'app.kubernetes.io/name=taskoid,app.kubernetes.io/component in (web,tailnet)' --replicas=0 &&
   kubectl --context <context> -n taskoid wait --for=delete pod -l 'app.kubernetes.io/name=taskoid,app.kubernetes.io/component in (web,tailnet)' --timeout=120s &&
   kubectl --context <context> -n taskoid get pods -l 'app.kubernetes.io/name=taskoid,app.kubernetes.io/component in (web,tailnet)'
   ```

2. **Operator workstation — capture cluster counts, web config and the
   encrypted PostgreSQL 17 dump**, then confirm writers stayed stopped and copy
   `<dump>.dump.gpg`, `<dump>.dump.gpg.sha256`, `passphrase`,
   `counts-cluster.txt`, and `cluster-web-config.env` to `/root/way-back/` on
   the **old host** (never the step-9 backup directory):

   ```bash
   umask 077
   mkdir -p /tmp/way-back
   { printf '\\set QUIET on\n\\pset format unaligned\n\\pset tuples_only on\n'; cat ops/backup/table-counts.sql; } |
     ops/k8s/scripts/database-shell.sh --context <context> | LC_ALL=C sort > /tmp/way-back/counts-cluster.txt
   printf 'SELECT count(*) FROM public.__drizzle_migrations;\n' |
     ops/k8s/scripts/database-shell.sh --context <context>
   kubectl --context <context> -n taskoid get cm taskoid-web-config \
     -o go-template='{{range $k, $v := .data}}{{printf "%s=%s\n" $k $v}}{{end}}' |
     LC_ALL=C sort > /tmp/way-back/cluster-web-config.env
   ```

   Obtain the `.dump.gpg` + `.sha256` either by:

   - **Shared backup job (preferred):** trigger one manual run now that writes
     are stopped, wait for completion, and download the new `.dump.gpg` and
     `.sha256` (plus passphrase from the password manager).
   - **Manual `backup.sh` (PostgreSQL 17 client on a host allowed by the
     managed server):** decode `ca.crt` from `DATABASE_CA_BASE64` in the
     cutover parameters file (`base64 -d > /tmp/way-back/ca.crt`, or
     `kubectl --context <context> -n taskoid get cm taskoid-database-ca -o jsonpath='{.binaryData.ca\.crt}' | base64 -d > /tmp/way-back/ca.crt`),
     write a mode-600 `PGPASSFILE` (`<DATABASE_HOST>:<DATABASE_PORT>:<database>:<role>:<password>`),
     and run:

     ```bash
     PGHOST=<DATABASE_HOST> PGHOSTADDR=<DATABASE_ADDRESS> PGPORT=<DATABASE_PORT> PGUSER=<owner_or_backup_role> PGDATABASE=<database> \
     PGSSLMODE=verify-full PGSSLROOTCERT=/tmp/way-back/ca.crt PGPASSFILE=/tmp/way-back/pgpass \
     BACKUP_PG_MAJOR=17 BACKUP_DIR=/tmp/way-back BACKUP_PASSPHRASE_FILE=/tmp/way-back/passphrase \
     ./ops/backup/backup.sh once
     rm -f /tmp/way-back/pgpass
     ```

   Confirm no in-progress Flux reconciliation brought a writer back during the
   dump (`No resources found`; if any pod appeared, stop it again and repeat
   step 2):

   ```bash
   kubectl --context <context> -n taskoid get pods -l 'app.kubernetes.io/name=taskoid,app.kubernetes.io/component in (web,tailnet)'
   ```

3. **Old host — preserve the pre-wayback state once, check out the cluster
   commit, stop Compose cleanly, and update `.env`** (saving commit, tag, and
   `.env` only when absent keeps a retry from overwriting the 16 fallback):

   ```bash
   umask 077 &&
   mkdir -p /root/way-back &&
   { [ -e /root/way-back/pre-wayback-commit.txt ] || git rev-parse HEAD > /root/way-back/pre-wayback-commit.txt; } &&
   { docker image inspect taskoid:pre-wayback-pg16 >/dev/null 2>&1 || docker tag taskoid:latest taskoid:pre-wayback-pg16; } &&
   { [ -e /root/way-back/env.pre-wayback ] || cp -p .env /root/way-back/env.pre-wayback; } &&
   git fetch origin &&
   git checkout <cluster-commit-sha> &&
   test -f docker-compose.pg17.yml &&
   docker compose -f docker-compose.prod.yml build app &&
   docker compose -f docker-compose.prod.yml --profile edge --profile backup --profile backup-offsite stop &&
   docker volume ls --filter name=taskoid_pgdata
   ```

   Update `.env` on the **old host** so it keeps the cluster's exact sign-in
   policy (never print secret values):

   - **Copy from `/root/way-back/cluster-web-config.env` (`taskoid-web-config`):**
     `TASKOID_AUTH_MODE`, `SIGN_IN_POLICY`, `TENANT_CREATION`, `SECURE_COOKIES`,
     `SESSION_COOKIE_SCOPE`, `APP_BASE_URL`, `APP_BASE_DOMAIN`,
     `DATABASE_MIGRATIONS_SCHEMA`, `OAUTH_SERVER`, plus `EMAIL_TRANSPORT` when
     `SIGN_IN_POLICY=closed-registration`, or all five `TOGETHER_OIDC_*`
     non-secret keys (`TOGETHER_OIDC_ISSUER`, `TOGETHER_OIDC_CLIENT_ID`,
     `TOGETHER_OIDC_OWNER_SUBJECT`, `TOGETHER_OIDC_OWNER_USER_ID`,
     `TOGETHER_OIDC_OWNER_WORKSPACE_ID`) when `SIGN_IN_POLICY=together-only`.
     (Without these, the server either refuses to boot or comes up with
     `SIGN_IN_POLICY=open` and `TENANT_CREATION=open`.)
   - **Add from the password manager:**
     - `BETTER_AUTH_SECRET` — without the cluster's secret, existing sessions,
       authenticator apps (TOTP) and backup codes stop working.
     - `TOKEN_PEPPERS` — without the cluster's peppers, existing API tokens fail
       and `OAUTH_SERVER=on` refuses to boot.
     - `TOGETHER_OIDC_CLIENT_SECRET` (only when `SIGN_IN_POLICY=together-only`)
       — without it, the server refuses to boot.
   - **Must differ from `taskoid-web-config` (set for the old Compose host):**
     - `COMPOSE_FILE=docker-compose.prod.yml:docker-compose.pg17.yml` — without
       it, plain `docker compose` starts PostgreSQL 16 on `pgdata`.
     - `APP_COMMIT_SHA=<cluster-commit-sha>` (the full SHA) — without it,
       `/api/health/ready` reports `unknown`.
     - `SEED_ON_START` — remove it or set `false`; `true` creates the demo
       account, whose password is public.
     - `AUTH_TRUSTED_PROXIES` — omit (defaults to Caddy's pinned `10.247.0.3`)
       or set to the old host's proxy; never copy `<POD_CIDR>`.
     - Keep the old host's `POSTGRES_*` and `DOMAIN_PROVISIONER`; Compose sets
       `DB_DRIVER`, `DATABASE_URL`, and `PORT` itself.

   Verify every required `.env` key is set before restoring (prints no
   secret values, exits non-zero if anything is missing, registration is open,
   demo seeding is on or `APP_COMMIT_SHA` is not the checked-out commit):

   ```bash
   sh -eu -c '
     missing=""
     for k in COMPOSE_FILE APP_COMMIT_SHA TASKOID_AUTH_MODE SIGN_IN_POLICY TENANT_CREATION SECURE_COOKIES SESSION_COOKIE_SCOPE APP_BASE_URL APP_BASE_DOMAIN DATABASE_MIGRATIONS_SCHEMA OAUTH_SERVER BETTER_AUTH_SECRET TOKEN_PEPPERS; do
       grep -Eq "^${k}=.+" .env || missing="${missing} ${k}"
     done
     grep -Eq "^TENANT_CREATION=\"?closed\"?$" .env || missing="${missing} TENANT_CREATION=closed"
     grep -Eq "^SECURE_COOKIES=\"?true\"?$" .env || missing="${missing} SECURE_COOKIES=true"
     [ "$(sed -n "s/^APP_COMMIT_SHA=//p" .env | tr -d "\"")" = "$(git rev-parse HEAD)" ] || missing="${missing} APP_COMMIT_SHA=$(git rev-parse HEAD)"
     if grep -v "^ *#" .env | grep "SEED_ON_START" | grep -Evq "=.?(false)?.?$"; then missing="${missing} SEED_ON_START=false"; fi
     if grep -Eq "^SIGN_IN_POLICY=\"?together-only\"?$" .env; then
       for k in TOGETHER_OIDC_ISSUER TOGETHER_OIDC_CLIENT_ID TOGETHER_OIDC_CLIENT_SECRET TOGETHER_OIDC_OWNER_SUBJECT TOGETHER_OIDC_OWNER_USER_ID TOGETHER_OIDC_OWNER_WORKSPACE_ID; do
         grep -Eq "^${k}=.+" .env || missing="${missing} ${k}"
       done
     elif grep -Eq "^SIGN_IN_POLICY=\"?closed-registration\"?$" .env; then
       grep -Eq "^EMAIL_TRANSPORT=.+" .env || missing="${missing} EMAIL_TRANSPORT"
     else
       echo "FAIL: SIGN_IN_POLICY must be together-only or closed-registration" >&2; exit 1
     fi
     if [ -n "$missing" ]; then echo "FAIL: missing or wrong .env keys:${missing}" >&2; exit 1; fi
     echo "OK: required .env keys present"
   '
   ```

4. **Old host — restore onto the fresh `pgdata_17` volume** (pass matching
   `COMPOSE_FILE` in the shell; `restore.sh` refuses before touching containers
   if `.env` sets a different or missing `COMPOSE_FILE`, if `COMPOSE_ENV_FILES`
   is set, or if the configured image major mismatches `RESTORE_PG_MAJOR`):

   ```bash
   COMPOSE_FILE=docker-compose.prod.yml:docker-compose.pg17.yml \
   PASSPHRASE_FILE=/root/way-back/passphrase \
   RESTORE_PG_MAJOR=17 \
   RESTORE_CONFIRM=taskoid \
   ./ops/backup/restore.sh /root/way-back/<dump>.dump.gpg
   ```

5. **Old host — prove row-count parity, readiness, and closed sign-in policy
   locally before moving DNS** (use plain `docker compose` now that `.env` sets
   `COMPOSE_FILE`; no `pnpm` required on the old host):

   ```bash
   docker compose exec -T postgres \
     psql -U "${POSTGRES_USER:-taskoid}" -d "${POSTGRES_DB:-taskoid}" -At -v ON_ERROR_STOP=1 \
     < ops/backup/table-counts.sql | LC_ALL=C sort > /root/way-back/counts-old-host.txt &&
   test -s /root/way-back/counts-old-host.txt &&
   cmp -s /root/way-back/counts-cluster.txt /root/way-back/counts-old-host.txt &&
   echo "OK: table counts match ($(wc -l < /root/way-back/counts-old-host.txt) tables)" &&
   docker compose up -d --wait app &&
   curl --fail --silent --show-error http://127.0.0.1:46317/api/health/ready &&
   curl --fail --silent --show-error http://127.0.0.1:46317/api/config &&
   test "$(curl --silent --output /dev/null --write-out '%{http_code}' -X POST -H 'content-type: application/json' -H 'Origin: https://<TASKOID_HOST>' -d '{"name":"Verify","email":"probe@example.invalid","password":"short"}' http://127.0.0.1:46317/api/auth/sign-up/email)" = "404" &&
   test "$(curl --silent --output /dev/null --write-out '%{http_code}' http://127.0.0.1:46317/api/v1/me)" = "401" &&
   docker volume ls --filter name=taskoid_pgdata
   ```

   Success requires: `cmp` exits `0`, `/api/health/ready` answers HTTP 200 with
   `<cluster-commit-sha>`, `/api/config` reports the cluster's `signIn.policy`
   (`together-only` with `"together":true`, or `closed-registration`),
   `/api/auth/sign-up/email` answers `404`, `/api/v1/me` answers `401`, and
   `docker volume ls` lists both `taskoid_pgdata` (untouched 16) and
   `taskoid_pgdata_17` (active 17).

6. **Make the cluster stop durable FIRST, then start Caddy/backups, move DNS,
   and run the attest-only smoke** (never two live systems at once):

   - On the **operator workstation**, inside a clean clone of the production
     repository, run `rollback-cutover.sh` above with `--without-tailnet`
     (Together cutover) or `--own-accounts` (`own-accounts` stage) and wait for
     it to confirm zero replicas.
   - On the **old host**, start Caddy and scheduled backups (add
     `--profile backup-offsite` if configured):

     ```bash
     docker compose --profile edge --profile backup up -d
     ```

   - Update DNS for `<TASKOID_HOST>` (A/AAAA/CNAME) to point back to the old
     host, then from the **operator workstation** confirm readiness and sign-in
     policy externally with the attest-only smoke:

     ```bash
     SMOKE_MODE=attest BASE_URL=https://<TASKOID_HOST> EXPECTED_SHA=<cluster-commit-sha> \
       EXPECTED_SIGN_IN_POLICY=<together-only|closed-registration> pnpm run smoke:remote
     ```

**If a step fails:**

- **Step 1 or 2:** cluster writers are still stopped or untouched; fix access
  and retry, or abandon the way back and resume the cluster.
- **Step 4 refuses before `up`** (`.env` `COMPOSE_FILE` mismatch,
  `COMPOSE_ENV_FILES`, or image major mismatch): no container was touched; pass
  matching `COMPOSE_FILE` and `RESTORE_PG_MAJOR` and re-run.
- **Step 4 fails on readiness timeout** (`docker compose logs postgres` shows
  `database files are incompatible with server`): PostgreSQL left the existing
  volume unchanged; stop the looping container with `docker compose stop postgres`,
  fix `COMPOSE_FILE` / `RESTORE_PG_MAJOR`, and re-run step 4.
- **Step 4 fails during decrypt / `pg_restore` or step 5 fails:** keep Caddy
  stopped, check `docker compose logs --tail=100 app`, fix the dump, `.env`, or
  checkout commit, and re-run.
- **Emergency fallback to the untouched PostgreSQL 16 volume** (accepts loss of
  post-cutover cluster writes): first run step 1 and `rollback-cutover.sh` from
  step 6 (`--without-tailnet` or `--own-accounts`) on the **operator
  workstation** if not already done, so the cluster stays stopped durably. Then
  on the **old host**, never boot the newer `taskoid:latest` image against
  `pgdata` (it would run newer migrations on `pgdata`); stop all profiles and
  restore the saved commit, image tag, and `.env` first, then move DNS back to
  the old host:

  ```bash
  docker compose --profile edge --profile backup --profile backup-offsite stop &&
  git checkout "$(cat /root/way-back/pre-wayback-commit.txt)" &&
  docker tag taskoid:pre-wayback-pg16 taskoid:latest &&
  cp -p /root/way-back/env.pre-wayback .env &&
  docker compose -f docker-compose.prod.yml --profile edge --profile backup up -d
  ```

## 13. Owner decisions still required before cutover

Recommendation first; none of these is decided by merging this directory.

1. **Service class of the instance.** Recommended: SIL-2 (real owner data,
   public host): tested backups, rehearsed restore, no secrets in agent reach,
   owner promotion.
2. **Exposure.** Recommended: public through Traefik and cert-manager, because a
   phone without VPN and remote MCP are the point of leaving the tailnet. The
   conservative choice is a tailnet-reachable host with a DNS-01 certificate.
3. **Hostname** on an owner-controlled DNS zone.
4. **Secrets.** Recommended: Option A. SOPS with age is the alternative.
5. **Tailnet listener on the cluster during the transition.** Recommended: yes,
   with its own tailnet tag, so agents keep working from day one.
6. **Backup frequency of the shared job** (§7): how much lost work is acceptable.
   Also its bucket, retention, versioning and key scope (a write-only key for the
   job, a read-only key for the restore check).
7. **Image registry visibility.** A private package needs the pull Secret; a
   public one makes `taskoid-registry` unnecessary.

## 14. Prerequisites: what is on `main` and what remains

### Cluster requirements

These manifests install none of the components below. The owner checks that the
cluster has them before `stage-3-gitops.yaml`.

| Component | Needed for | Tested version |
| --- | --- | --- |
| Kubernetes 1.29 or newer | native sidecar in the in-cluster drill (`test-1`) | k3s v1.37.2+k3s1, with these manifests |
| Flux: `source-controller` and `kustomize-controller`, API `source.toolkit.fluxcd.io/v1` and `kustomize.toolkit.fluxcd.io/v1` | the `GitRepository` and the three `Kustomization` objects in `taskoid-gitops` | v2.10.0: verifies the signed commit and reconciled all four of the earlier `Kustomization` objects on k3s v1.37.2+k3s1 (§11). Its `flux check --pre` requires Kubernetes 1.35 or newer |
| cert-manager with a ready `ClusterIssuer` named in `CLUSTER_ISSUER` | `taskoid-web-tls` for the public Ingress; not used by the tailnet listener | v1.21.3: a Let's Encrypt `ClusterIssuer` with HTTP-01 through Traefik issued the certificate of a public Taskoid staging host |
| Traefik as the ingress controller | the public Ingress | the one bundled with k3s v1.37.2+k3s1 |

```bash
flux --context <context> check --components=source-controller,kustomize-controller &&
kubectl --context <context> get clusterissuer <CLUSTER_ISSUER> -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}'
```

The first command must pass and the second must print `True`. Flux did not fit
next to other workloads on a 4 GiB node without swap: in two trials the API
server stopped answering, the second time for about 8 minutes although the node
had reported about 780 MiB as available. Do not install Flux on such a node.
In the rehearsal of §11 the two Flux controllers peaked at 103 MiB (working set)
and Taskoid with its database, tailnet pod, web and Jobs at 301 MiB, without a
running `tailscaled`, backup or drill. The whole node, k3s and cert-manager
included, peaked at about 1.9 GiB with almost no user traffic.

**Node kernel, for PostgreSQL inside the cluster only.** On Ubuntu's `7.0.0-48-generic` the default AppArmor profile of
containerd blocks signals between processes of one container, and PostgreSQL
never becomes ready: `pg_ctl: could not send stop signal: Permission denied`.
`7.0.0-43-generic` denied the same signals on another cluster. The rehearsal
passed on `7.0.0-28-generic`. A node that installs updates by itself can start
with a newer kernel after any restart, so keep the tested kernel pinned until a
newer one is proved. Read the kernel in use; the checkpoint command below can
verify PostgreSQL only once `taskoid-postgres-0` is running:

```bash
kubectl --context <context> get nodes -o custom-columns=NAME:.metadata.name,KERNEL:.status.nodeInfo.kernelVersion &&
kubectl --context <context> -n taskoid exec taskoid-postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d taskoid -c CHECKPOINT'
```

### Shared database backup (required before cutover)

The shared backup job for the managed PostgreSQL server and its restore check
live outside this repository and are a required precondition before any cutover
writes real data. Complete the [Shared backup gate](#shared-backup-gate) (§12)
— checks 1–3 at step 8 and check 4 in step 10 before step 13 in the normal
cutover, or all four checks before E4 / P5 — including `ALTER DEFAULT PRIVILEGES`
(§8) and a successful backup and restore check (passing even on an empty,
migrated database, §7).

### P1: registration is open by default

A server without explicit settings runs `SIGN_IN_POLICY=open` and
`TENANT_CREATION=open`. That suits self-hosting on a private network. On a public
host it lets anyone create an account and a workspace, use the instance's storage
and make it send sign-up mail to addresses they choose. It does not open other
tenants' data.

Every host reachable from the internet must therefore set
`SIGN_IN_POLICY=together-only` or `SIGN_IN_POLICY=closed-registration`, and
`TENANT_CREATION=closed`. Every `prod-1` app overlay already does. After every promotion of the web app confirm it from outside
with the attest-only smoke (§12), which fails on any sign-in policy other than the expected one, and
never replace `taskoid-web-config` with a hand-written one.

### On `main`

- `pnpm run db:link-owner`, built into the image as
  `server/adapters/db/link-owner.js`, which the cutover migrate Job runs after
  the migrations;
- the together-only sign-in and the OAuth 2.1 server (`OAUTH_SERVER`, `off` by
  default, `on` in `app-cutover` and `app-own-accounts`) with their settings from ADR-0022;
  `config-regression` keeps the key names of `base/app/web-config.yaml`,
  `create-secrets.sh` and the cutover kit inside the server's settings schema;
- `AUTH_TRUSTED_PROXIES`: IP addresses and CIDR subnets, checked at boot. A
  malformed or empty list, a `/0` prefix and an IPv6 subnet that covers
  IPv4-mapped addresses stop the server; write an IPv4 pod subnet in IPv4 form;
- `TASKOID_TAILSCALE_ALLOW_KUBERNETES_LOOPBACK`: lifts only the refusal to boot
  `tailscale-single-owner` inside a pod. The loopback bind, the pinned host and
  the Tailscale identity check of every request stay as they are;
- the attest-only mode of `pnpm run smoke:remote` (§12);
- the mock issuer workload in `overlays/test-1/stack` (§11). `config-regression`
  keeps it out of `base`, `overlays/prod-1` and `bootstrap`.

- `pnpm run db:first-account`, built into the image as
  `server/adapters/db/first-account.js`, and `scripts/first-account.sh`, which
  runs it in the cluster (§12, "Empty start");
- `pnpm run db:password-link`, built into the image as
  `server/adapters/db/password-link.js`, and `scripts/password-link.sh`, which
  runs it in the web pod (§12, step P6);
- `.github/workflows/release-image.yml`, active since 2026-12-26 (run
  `51996202394` built `6adcce1`).

### Still missing

This item blocks the browser sign-in of the rehearsal:

- a routable callback on `test-1`. The app serves the SPA, `/api` and the callback
  `/api/auth/together/callback` at the host root, while the overlay's ingress
  owns only `/<REHEARSAL_PATH>` on a host shared with other apps. It needs either
  a hostname of its own for the rehearsal or base-path support in the product.

## 15. Where this differs from the blueprint

- The database is managed outside the cluster, and so are its backup and restore
  check (§7). The next four points describe the in-cluster database of `test-1`.
- `taskoid-backup-secrets` carries `PGPASSWORD`, not a `DATABASE_URL`:
  `backup.sh` reads the libpq variables, and the host, database and role are not
  secret, so they sit in the manifest.
- A fourth Kustomization and a narrow reconciler Role in `taskoid-drill` keep
  the drill on the promoted digest; the managed setup has neither.
- The drill also fails on a dump older than 2 hours, matching the off-site
  alert. Audit age is diagnostic only: a quiet board is valid.
  `DRILL_AUDIT_WINDOW_SECONDS` controls that diagnostic. The drill proves that
  a recent off-site dump restores and boots, not that every source write was
  captured or that the one-hour RPO was met.
- `bootstrap-roles.sh` and `database-roles.sql` are added: the blueprint names
  the roles but no step that creates them.
- Pod templates carry release and configuration annotations (§6).
- The provider creates the database roles before anything runs, and the migrate
  Job grants their rights.
- The app and the migrate Job have overlays per auth stage (`app`/`app-cutover`,
  `migrate`/`migrate-cutover`, and `…-own-accounts`), chosen by `promote.sh --auth-stage`, so the
  sign-in cutover and its rollback are one promotion each and only the cutover
  links the owner (§12).
- `taskoid-app-env` requires `TOKEN_PEPPERS` from the first promotion, because
  `OAUTH_SERVER=on` refuses to boot without it. `OAUTH_KEYS` and
  `FIELD_ENCRYPTION_KEY` are left out: the server's settings schema has neither.

## 16. Assumptions to verify in the rehearsal

Confirmed on 2026-12-25 (§11): the app image runs with a read-only root filesystem
and a `/tmp` `emptyDir`; health routes answer on the pod address without tenant
resolution; the app runs on a role without DDL; the cluster runs Kubernetes 1.29
or newer; the bundled Traefik answers `503` for the public host while
`taskoid-web` has no endpoints; the reconciler's Roles are enough for the health
checks of all four `Kustomization` objects.

Still open:

- The managed server accepts the cluster's connections with `sslmode=verify-full`
  through the Service `<DATABASE_HOST>`, and the network policy matches the
  address that the pods really reach.
- `tailscaled` in userspace mode satisfies Pod Security `restricted` and serves
  LocalAPI to another container of the pod.
- `tailscaled` keeps its node state in the Secret `taskoid-tailscale-state`
  through the Kubernetes API. The network path is open (§6, `KUBE_API_ADDRESS`);
  the write itself is not proved with the real `tailscaled`.
- The cluster issuer's HTTP-01 solver uses a `ClusterIP` Service and pods
  labelled `acme.cert-manager.io/http01-solver: "true"` on port 8089.
- The cluster is single-stack IPv4 (the egress blocks are IPv4 only).
- The web app does not work under a path prefix today (`test-1` only, §14).
