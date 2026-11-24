# ADR-0012: Docker is the primary target; Vercel only hosts the SIL-0 demo (D12)

Status: Accepted 2026-11-18, M0

Amends: the foundation's equal deployment targets with Vercel as the default and
Docker as the full-runtime escape hatch —
[architecture.md §Deployment matrix](../foundation/architecture.md#deployment-matrix)
and the release topology of
[ADR-0003](../foundation/decisions/0003-vercel-environments.md).

Divergence: D12 of [PRD §11.2](../PRD.md) · Relies on: Q3 ★A

## Context and why

The foundation makes Vercel the default because it is the simplest target for
most applications, and states the limit itself: Vercel is invocation-only, so
anything that needs a resident process lives on the Docker target.

Taskoid's core features need one:

- the SSE stream (ADR-0002) and the remote MCP endpoint hold connections open;
  Vercel Functions end streams at 800 s (1800 s in beta) and keep broadcast
  state per instance [R06b §1](../research/06b-hosting-byo-appstore-billing.md),
  [R05 §4](../research/05-shared-core-and-sync.md);
- the jobs worker (ADR-0011) runs reminders within ±60 s and webhook retries;
- self-hosting is first-class (P9), so the self-host image must be the tested
  product, not a secondary build.

Q3 ★A hosts the paid plan on Fly.io containers with Neon and R2, which runs the
same image.

## Decision

1. The Docker image (`Dockerfile`, `docker-compose.prod.yml`,
   `docker-entrypoint.sh`, `Caddyfile`) is the primary and reference target for
   self-host and hosted alike.
2. Vercel is kept only for the SIL-0 demo (US-081). The same commit still builds
   there (`vercel.json`, `api/index.ts`), but with no SSE route, no remote MCP,
   no jobs and no storage; the web app polls `/changes` every 15 s.
3. Hosted promotion and environments are re-decided for Fly in M8 (US-075); until
   then ADR-0003 describes only the demo.
4. Development uses the compose stack when a Docker daemon answers and a native
   per-user Postgres and Mailpit otherwise (`scripts/dev-stack.ts`); CI proves
   the compose path.

## Consequences

- FR-17 of the foundation PRD ("same commit, only env differs") still holds, with
  a reduced feature set on Vercel that the server declares through its env
  schema instead of failing at runtime.
- `docker-smoke` becomes a required check, as important as `smoke`.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 (now) | `Dockerfile`, `docker-compose.prod.yml` and `docker-entrypoint.sh` are the reference packaging (the workspace-aware build is recorded in FOUNDATION.md); `scripts/dev-stack.ts` keeps the compose path next to the native one. US-005, later in this milestone, brings `docker-smoke` (build the image, boot compose, run the smoke CLI against the container) as a required pull-request check next to `check`, `smoke` and `e2e`. |
| M1 (US-022) | The compose file carries the `backup` and `backup-offsite` profiles; `dr-acceptance` (staged in `.github/workflows-staged/` until the owner moves it) backs up a seeded compose stack, destroys it, restores into a fresh one with `ops/backup/restore.sh` and runs the smoke CLI against it, weekly and on changes under `ops/backup/**` or the compose files. |
| M2 (US-028) | The server env schema declares the live-update mode; with `VERCEL` set, the stream route is not mounted and the web falls back to polling. Unit tests cover both modes, and smoke asserts the mounted route on the resident target. |
| M3 (US-035) | Remote MCP is mounted only on the resident target. |
| M8 (US-075, US-081) | Hosted promotion on Fly is decided in its own ADR; the SIL-0 demo deploy gets a post-deploy smoke. |
