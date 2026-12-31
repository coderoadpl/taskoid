# Quick Wins JSON Importer (`taskoid import quick-wins`)

> **Format status — to be verified against the real file:** The real `quick-wins.json` lives on another machine and was not read. Based on second-hand notes (69 tasks across 22 projects checked against `openapi.json 0.1.0`, four bucket labels + flag labels, and `taskoidPayload` holding consecutive `POST /api/v1/tasks/bulk` `mode: "partial"` bodies of at most 50 `create` ops), this command uses the simplest strict reading below and rejects unrecognized shapes with exact JSON paths.

## Open questions to check against the real `quick-wins.json`

1. **Where the project list (and label / bucket-label list) sits in the file:** this implementation expects top-level `projects[]`, `labels[]`, and `bucketLabels` (4 label names) beside `taskoidPayload[]`.
2. **How operations in `taskoidPayload` refer to projects, statuses, and labels that do not exist yet:** this implementation accepts either real Taskoid public IDs (`prj_…`, `sts_…`, `lbl_…`) or exact project keys (`^[A-Z]{2,6}$`), status names, and label names, and explicitly rejects placeholder syntax (`{{…}}`, `${…}`, `<…>`).
3. **Whether other top-level fields exist:** unknown fields at any level are currently rejected by strict Zod schemas; any real metadata keys should be explicitly added once verified.

## Usage

```bash
# Dry run (default): validates file, reads live Taskoid state, writes NOTHING
taskoid import quick-wins path/to/quick-wins.json

# JSON output (single envelope on stdout; taxonomy exit code)
taskoid --json import quick-wins path/to/quick-wins.json

# Apply: creates missing projects, reads their statuses, creates missing labels,
# then submits planned create ops via POST /api/v1/tasks/bulk
taskoid import quick-wins path/to/quick-wins.json --apply

# Global --dry-run always wins over --apply
taskoid --dry-run import quick-wins path/to/quick-wins.json --apply
```

## Accepted input format (strict Zod + contract validation)

- `projects` (optional, default `[]`): array of `POST /api/v1/projects` inputs (`projectCreateInputSchema`), with `parentId` accepting `null`, a `prj_…` ID, or an uppercase project key (`2–6` letters).
- `labels` (optional, default `[]`): array of `POST /api/v1/labels` inputs (`newLabelSchema`: `{ name, color? }`).
- `bucketLabels` (required): array of **exactly 4** distinct bucket label names (data in the file, never hardcoded in code).
- `taskoidPayload` (required, `>= 1`): array of `POST /api/v1/tasks/bulk` request bodies (`taskBulkInputSchema` / `taskBulkEnvelopeSchema`), each with `mode` (`"partial"` or `"atomic"`) and `1–50` operations (`TASK_BULK_MAX_OPS = 50`). (Note: agent-bound API tokens are capped at 25 operations per bulk request by the server; run with a workspace member session or <= 25 ops/batch when using an agent token.)
  - Only `op: "create"` is accepted; mutating ops (`update`, `delete`, etc.) are rejected before the first request.
  - `clientItemId` must be unique across **all** batches in `taskoidPayload`; it is the stable deduplication key and is stored in `externalRefs` as `{ "source": "quick-wins", "id": "<clientItemId>" }`.
  - Every task must carry **exactly one** of the 4 `bucketLabels` (empty buckets with 0 tasks are valid).

### Neutral example (invented projects, labels, and tasks)

```json
{
  "projects": [
    { "key": "WEB", "name": "Website", "description": "The public site" },
    { "key": "OPS", "name": "Operations" },
    { "key": "DOC", "name": "Documentation", "color": "blue" }
  ],
  "labels": [
    { "name": "BUCKET_ALPHA", "color": "red" },
    { "name": "BUCKET_BETA", "color": "orange" },
    { "name": "BUCKET_GAMMA", "color": "blue" },
    { "name": "BUCKET_DELTA", "color": "gray" },
    { "name": "flag-review", "color": "purple" }
  ],
  "bucketLabels": [
    "BUCKET_ALPHA",
    "BUCKET_BETA",
    "BUCKET_GAMMA",
    "BUCKET_DELTA"
  ],
  "taskoidPayload": [
    {
      "mode": "partial",
      "ops": [
        {
          "clientItemId": "qw-alpha-1",
          "op": "create",
          "input": {
            "title": "Fix hero heading spacing",
            "description": "Tighten top margin on narrow screens.",
            "projectId": "WEB",
            "statusId": "Todo",
            "priority": 2,
            "labelIds": ["BUCKET_ALPHA", "flag-review"],
            "due": { "kind": "date", "date": "2027-02-10" },
            "durationMinutes": 15,
            "estimate": 1
          }
        }
      ]
    },
    {
      "mode": "partial",
      "ops": [
        {
          "clientItemId": "qw-gamma-1",
          "op": "create",
          "input": {
            "title": "Archive outdated drafts",
            "projectId": "DOC",
            "statusId": "Backlog",
            "labelIds": ["BUCKET_GAMMA"],
            "start": { "kind": "date", "date": "2027-02-01" },
            "blocked": true,
            "blockedReason": "Waiting for archive folder"
          }
        }
      ]
    }
  ]
}
```

## Validation and recovery

The file adapter (`packages/domain/src/quick-wins-file.ts`) is provisional. It rejects unknown fields and unresolved placeholder syntax. The CLI rejects non-null `assigneeActorId` values because the member directory does not expose live actor IDs. Omit the field for unassigned tasks. The importer checks parent depth and project, and checks that an explicitly linked epic is open, before writing.

Preview uses the current OAuth access token without refreshing it or updating the profile. If it has expired, sign in separately. File-local errors return exit 2 without a request. Resolving public IDs, bucket membership by label ID, and other workspace state requires reads. An invalid live plan returns exit 2 and a conflict returns exit 6, including during preview. A concurrent change can still fail a write after earlier projects, labels or batches have committed; the import is not a single transaction.

After an unknown outcome the same remaining payload reuses its key. A complete partial-mode response containing failures advances the saved attempt number, so fixing the cause permits a fresh request even if every operation failed. Keep the receipt file between attempts. Other external references must be unique in the input and must not belong to an unrelated task.

## Safety guarantees

1. **Dry run by default:** Without `--apply` (or when global `--dry-run` is set), only `GET` requests are sent and nothing is written locally or remotely.
2. **Validate before first request:** The entire file is validated with Zod and the `@taskoid/contract` bulk/project/label schemas before any HTTP request. One locally invalid entry or unknown field means zero requests, zero writes, exit code `2` (`validation`), and a list of all errors with JSON paths.
3. **Idempotent deduplication & crash recovery:** Projects, labels, and tasks use deterministic `Idempotency-Key` headers, `externalRefs: [{ source: "quick-wins", id: "<clientItemId>" }]`, and atomic `0600` receipt + `.lock` storage under `~/.config/taskoid/quick-wins-import/` (reusing the Todoist importer's receipt store). Rerunning after interruption or a lost HTTP response finishes remaining work without duplicates.
4. **Safe `mode: "partial"` error reporting:** When single operations inside a `partial` bulk batch fail, every succeeded task is persisted to receipts, every failed operation is reported with its batch index, `clientItemId`, error code, and message, the command exits with the failure's taxonomy code, and rerunning `--apply` skips all succeeded items and retries only what remains.
5. **No silent overwrites:** Differing existing projects, labels, or tasks are reported as `changed` with per-field diffs and left untouched; the importer never sends `PATCH`, `PUT`, or `DELETE`.
6. **Conflicts block `--apply`:** Conflicts detected by the planner (archived target project, unlinked existing task with the same title in the target project, duplicate titles in the same project within the file, or a previously imported entity that was deleted/trashed) exit with code `6` (`conflict`) and write nothing.
