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
`acme`; `TASKOID_API_URL` (or `BASE_URL`) and `TASKOID_TENANT` point it
elsewhere. It signs in only with the published demo credential, so no real
password ever reaches a command line (the agent refuses any other value). It
uses nothing but the CLI: every step prints the `taskoid --json …` command, its
exit code and its full JSON envelope (`DEMO_ECHO_LINES` optionally caps the
lines printed per envelope; passwords and session tokens are printed as
`<redacted>`). Each run creates its own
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
   first, with the project's task count and the updated task's priority and
   completion unchanged afterwards, then applied, after which the task is at
   priority 1 and completed.
8. `task delete`, `trash list --type task`, `task restore`.
9. The audit trail of every entity the run touched.

## Transcript excerpt (elitedesk-800-g5, 2026-11-24)

Recorded against a freshly seeded server; this was the second run against the
same workspace. The run printed 9,803 lines because every envelope is shown
in full; the excerpt keeps whole envelopes and marks the commands it leaves out
with `[…]`. The last envelope is the `task get` after the applied bulk: the
priority and the completion it checks are the two bulk operations a dry run
must not persist.

```text
# Taskoid M1 demo — run 2026-11-24-dd6ceb against http://localhost:33447 (workspace acme)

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
$ taskoid --json me
# exit 0
{
  "ok": true,
  "data": {
    "user": {
      "id": "Brm9u3wSUKkaUojNqqeQgj3ymhtzSnQi"
    },
    "email": "demo@taskoid.test",
    "name": "Demo User",
    "emailVerified": true,
    "actor": {
      "id": "act_01m87gmv7ken5rxqg16m248gbc",
      "kind": "human",
      "displayName": "Demo User"
    },
    "workspace": {
      "name": "Acme Sp. z o.o.",
      "timezone": "UTC",
      "weekStart": 1,
      "locale": "en",
      "id": "wsp_01m87gmv72f6j8c9be3q4w43rh",
      "slug": "acme"
    },
    "inboxProjectId": "prj_01m87gmv74et3836mf1cqbv8z5",
    "scopes": []
  }
}

[…]

## 5. Complete a parent: the open_subtasks guard, then the real completion
$ taskoid --json task complete tsk_01m87gnxfsf1eardxhp604tca5
# exit 6
{
  "type": "https://github.com/coderoadpl/taskoid/blob/main/docs/errors.md#conflict",
  "title": "conflict",
  "status": 409,
  "detail": "Task has open subtasks",
  "instance": "/api/v1/tasks/tsk_01m87gnxfsf1eardxhp604tca5/complete",
  "ok": false,
  "code": "conflict",
  "requestId": "f21b0655-a263-4f0a-98da-f29318cfa41d",
  "retryable": false,
  "details": {
    "reason": "open_subtasks"
  }
}
[…]

## 7. A three-operation bulk: dry run first, then apply
[…]
$ taskoid --json --dry-run task bulk --file /tmp/demo-m1-jYNL0N/bulk.json
[…]
$ taskoid --json task get tsk_01m87gny3yej0b617e0981ap5d
# exit 0
{
  "ok": true,
  "data": {
    "task": {
      "title": "Check the migration",
      "description": "",
      "parentId": null,
      "projectId": "prj_01m87gmv74et3836mf1cqbv8z5",
      "statusId": "sts_01m87gmv76fsnryh8kke8seyj4",
      "sectionId": null,
      "priority": 1,
      "labelIds": [
        "lbl_01m87gnw7hf9avhm1p3dd55amd"
      ],
      "due": null,
      "deadline": null,
      "start": null,
      "durationMinutes": null,
      "estimate": null,
      "blocked": false,
      "blockedReason": null,
      "assigneeActorId": null,
      "externalRefs": [],
      "id": "tsk_01m87gny3yej0b617e0981ap5d",
      "tenantId": "tenant-acme",
      "workspaceId": "wsp_01m87gmv72f6j8c9be3q4w43rh",
      "ref": "INB-2",
      "statusCategory": "completed",
      "rank": "V1V",
      "createdBy": "Brm9u3wSUKkaUojNqqeQgj3ymhtzSnQi",
      "createdByActorId": "act_01m87gmv7ken5rxqg16m248gbc",
      "updatedByActorId": "act_01m87gmv7ken5rxqg16m248gbc",
      "createdAt": "2026-11-24T19:31:46.942Z",
      "updatedAt": "2026-11-24T19:31:58.292Z",
      "completedAt": "2026-11-24T19:31:58.292Z",
      "cancelledAt": null,
      "version": 7
    },
    "labels": [
      {
        "name": "m1-agent-2026-11-24-dd6ceb",
        "color": "gray",
        "id": "lbl_01m87gnw7hf9avhm1p3dd55amd",
        "workspaceId": "wsp_01m87gmv72f6j8c9be3q4w43rh",
        "rank": "V2V",
        "createdAt": "2026-11-24T19:31:45.015Z",
        "updatedAt": "2026-11-24T19:31:45.015Z",
        "version": 1
      }
    ]
  }
}
[…]

## 9. The audit trail of this run
[…]
     26  project.create   prj_01m87gnt9ef9fs6c1p7adh6qg2
     33  section.create   sec_01m87gntxdf6hamr11k9hb8qt7
     34  section.create   sec_01m87gnvkafya9mnekw0dhgfdn
     35  label.create     lbl_01m87gnw7hf9avhm1p3dd55amd
     36  label.create     lbl_01m87gnwv7e039yzpx28mgsvss
     37  task.create      tsk_01m87gnxfsf1eardxhp604tca5
     38  task.create      tsk_01m87gny3yej0b617e0981ap5d
     39  task.create      tsk_01m87gnys1eagtnqcck8m57qmz
     40  task.update      tsk_01m87gny3yej0b617e0981ap5d
     41  task.update      tsk_01m87gny3yej0b617e0981ap5d
     42  task.completed   tsk_01m87gnys1eagtnqcck8m57qmz
     43  task.completed   tsk_01m87gnxfsf1eardxhp604tca5
     44  task.update      tsk_01m87gny3yej0b617e0981ap5d
     45  task.revert      tsk_01m87gny3yej0b617e0981ap5d (reverts aud_01m87gp3z4e6j94r4ea82bjj5k)
     46  task.create      tsk_01m87gp96mf9ta8dnh34ngc8nn
     47  task.completed   tsk_01m87gny3yej0b617e0981ap5d
     48  task.create      tsk_01m87gpbjtey29k3svatz2yk58
     49  task.delete      tsk_01m87gpbjtey29k3svatz2yk58
     50  task.restore     tsk_01m87gpbjtey29k3svatz2yk58

demo:m1: PASS (run 2026-11-24-dd6ceb, project MLBHKU, 19 audit events)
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
| Source database (create, migrate, seed, boot) | 7.8 |
| Workload through the CLI | 15.9 |
| Backup (pg_dump, encrypt, verify, publish) | 1.5 |
| Restore (checksum, decrypt, pg_restore into a fresh database) | 0.9 |
| Verify the restored stack through the CLI | 7.7 |
| **Drill total** (NFR-9 limit 1800) | **35.0** |

26 tables, 125 rows and 20 audit events were identical after the restore.
This run used the native dev stack and `restore.sh` in direct mode; it says
nothing yet about the compose stack.

**Pending: the compose-stack drill has not run yet.** Its workflow,
`dr-acceptance`, is staged at `.github/workflows-staged/dr-acceptance.yml`
and runs only after the owner moves it into `.github/workflows/`
([runbook](../ops/backup/README.md#ci-drill-dr-acceptance)). Until its first
green run, the compose `backup` service (non-root, read-only), the restore
into fresh volumes and the compose drill time are unverified; the unit tests
of compose mode stub Docker.
