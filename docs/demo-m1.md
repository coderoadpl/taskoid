# M1 demo: an agent drives Taskoid through the CLI, then the data survives a restore

PRD §20.2 sets the M1 demo as "Agent-style script creates, moves, completes and
reverts tasks via CLI; restore into fresh stack" with the exit criterion
"restore drill < 30 min". Two scripts show it:

- `pnpm run demo:m1` — the agent half, against any running server;
- `pnpm run dr:drill` — the restore half, timed against NFR-9
  ([runbook](../ops/backup/README.md#local-timed-drill-pnpm-run-drdrill)).

## Run it

```bash
pnpm run db:up && pnpm run db:migrate && pnpm run db:seed
pnpm run dev:server &
pnpm --silent run demo:m1
```

The script talks to `http://localhost:46317` as `demo@taskoid.test` in workspace
`acme`; `TASKOID_API_URL` (or `BASE_URL`), `TASKOID_TENANT`, `DEMO_EMAIL` and
`DEMO_PASSWORD` point it elsewhere. It uses nothing but the CLI: every step
prints the `taskoid --json …` command, its exit code and its JSON envelope
(`DEMO_ECHO_LINES`, default 40, caps the lines printed per envelope; passwords
and session tokens are printed as `<redacted>`). Each run creates its own
project key, labels and task titles, so it can run any number of times against
the same workspace, and it exits non-zero on the first unexpected exit code or
envelope.

The steps:

1. `health`, `login`, `me` (the Inbox project id comes from `me`).
2. `project add` with a fresh key, two `section add`.
3. Two `label add`, two `task add --label …`, a subtask with `--parent`.
4. `task move` between the two sections, then into the Inbox project with
   `--section null`.
5. `task complete` on the parent is refused with exit 6 `conflict` and
   `details.reason: open_subtasks`; completing the subtask, then the parent,
   succeeds.
6. `task update` introduces a typo, `audit list --all` finds the event,
   `audit revert` restores the title.
7. A three-operation `task bulk` (create, update, complete): `--dry-run`
   first, with the project's task count unchanged afterwards, then applied.
8. `task delete`, `trash list --type task`, `task restore`.
9. The audit trail of every entity the run touched.

## Transcript excerpt (elitedesk-800-g5, 2026-11-24)

Recorded with `DEMO_ECHO_LINES=12` against a freshly seeded server; this was the
second run against the same workspace.

```text
# Taskoid M1 demo — run 2026-11-24-b079da against http://localhost:44053 (workspace acme)

## 1. Health and sign-in
$ taskoid --json health
# exit 0
{
  "ok": true,
  "data": {
    "version": "0.1.0",
    "sha": "unknown",
    "status": "ok",
    "database": "up"
  }
}
$ taskoid --json login --email demo@taskoid.test --password '<redacted>'
# exit 0
{
  "ok": true,
  "data": {
    "token": "<redacted>",
    "twoFactorRedirect": false
  }
}

## 4. Move a task between sections, then into another project
$ taskoid --json task move tsk_01m87ebzrae2dt8rg9trsxj9n9 --section sec_01m87ebxfxf7rspvkhwgm0pazs
# exit 0
…
$ taskoid --json task move tsk_01m87ebzrae2dt8rg9trsxj9n9 --project prj_01m87eb37yfh1rz8m19nmskpkb --section null
# exit 0
…

## 5. Complete a parent: the open_subtasks guard, then the real completion
$ taskoid --json task complete tsk_01m87ebz6bfzrbd3hkg0c74exp
# exit 6
{
  "type": "https://github.com/coderoadpl/taskoid/blob/main/docs/errors.md#conflict",
  "title": "conflict",
  "status": 409,
  "detail": "Task has open subtasks",
  "instance": "/api/v1/tasks/tsk_01m87ebz6bfzrbd3hkg0c74exp/complete",
  "ok": false,
  "code": "conflict",
  "requestId": "c44b7b11-1fe1-467e-91ba-c806013ef4be",
  "retryable": false,
  "details": {
    "reason": "open_subtasks"
  … 2 more lines
$ taskoid --json task complete tsk_01m87ec0aafw5b1ybk1kzejpxd
# exit 0
…
$ taskoid --json task complete tsk_01m87ebz6bfzrbd3hkg0c74exp
# exit 0
…

## 6. Revert a change through the audit log
$ taskoid --json task update tsk_01m87ebzrae2dt8rg9trsxj9n9 --title 'Chek the migraton'
# exit 0
…
$ taskoid --json audit revert aud_01m87ec463f73spt7fwbbj089y
# exit 0
{
  "ok": true,
  "data": {
    "revertedEventId": "aud_01m87ec463f73spt7fwbbj089y",
    "entityType": "task",
    "entity": {
      "title": "Check the migration",
…

## 7. A three-operation bulk: dry run first, then apply
$ taskoid --json --dry-run task bulk --file /tmp/demo-m1-Y18E80/bulk.json
# exit 0
{
  "ok": true,
  "data": {
    "dryRun": true,
    "result": {
      "mode": "atomic",
…
$ taskoid --json task bulk --file /tmp/demo-m1-Y18E80/bulk.json
# exit 0
…

## 9. The audit trail of this run
     26  project.create   prj_01m87ebwcsetvvpe1y2tfsrsnx
     33  section.create   sec_01m87ebwyffnateq01z46xvr81
     34  section.create   sec_01m87ebxfxf7rspvkhwgm0pazs
     35  label.create     lbl_01m87eby23ebkrks75s0z9y1m0
     36  label.create     lbl_01m87ebym7frpryeczd23e86a6
     37  task.create      tsk_01m87ebz6bfzrbd3hkg0c74exp
     38  task.create      tsk_01m87ebzrae2dt8rg9trsxj9n9
     39  task.create      tsk_01m87ec0aafw5b1ybk1kzejpxd
     40  task.update      tsk_01m87ebzrae2dt8rg9trsxj9n9
     41  task.update      tsk_01m87ebzrae2dt8rg9trsxj9n9
     42  task.completed   tsk_01m87ec0aafw5b1ybk1kzejpxd
     43  task.completed   tsk_01m87ebz6bfzrbd3hkg0c74exp
     44  task.update      tsk_01m87ebzrae2dt8rg9trsxj9n9
     45  task.revert      tsk_01m87ebzrae2dt8rg9trsxj9n9 (reverts aud_01m87ec463f73spt7fwbbj089y)
     46  task.create      tsk_01m87ec7erf77sh983km3wtz3d
     47  task.completed   tsk_01m87ebzrae2dt8rg9trsxj9n9
     48  task.create      tsk_01m87ec8hseta8e5rbqm8e7y9m
     49  task.delete      tsk_01m87ec8hseta8e5rbqm8e7y9m
     50  task.restore     tsk_01m87ec8hseta8e5rbqm8e7y9m

demo:m1: PASS (run 2026-11-24-b079da, project MONAIH, 19 audit events)
```

The bulk's update and completion of the same task land in one audit event
(seq 47 carries the `priority` change next to the completion fields).

## Restore into a fresh stack

`pnpm run dr:drill` on the same host, same day: the drill wrote its own CLI
workload into `taskoid_dr_source`, backed it up with `ops/backup/backup.sh`,
restored it with `ops/backup/restore.sh` into a freshly recreated
`taskoid_dr_restore`, booted the real server on it and got identical answers
from the CLI.

| Phase | Seconds |
|---|---|
| Source database (create, migrate, seed, boot) | 5.9 |
| Workload through the CLI | 12.1 |
| Backup (pg_dump, encrypt, verify, publish) | 1.4 |
| Restore (checksum, decrypt, pg_restore into a fresh database) | 0.8 |
| Verify the restored stack through the CLI | 5.9 |
| **Drill total** (NFR-9 limit 1800) | **27.2** |

26 tables, 125 rows and 20 audit events were identical after the restore. The
compose-stack version of the same drill runs in CI as `dr-acceptance`
([runbook](../ops/backup/README.md#ci-drill-dr-acceptance)).
