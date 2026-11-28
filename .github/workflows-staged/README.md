# Staged workflows

The agent token has no `workflow` scope, so agents stage workflow files here
under the name they will have in `.github/workflows/`, and the owner moves them
into place. `.github/workflows/` already exists, so move the file, not this
directory.

| Workflow | Staged by | What it does | Move command |
|---|---|---|---|
| `visual-baselines.yml` | M2 PR 1 (theme shell, [UI direction §10](../../docs/design/ui-direction.md#10-implementation-slicing-story-sized-prs)) | Renders the `visual/` baselines on the linux runner (ADR-0008); dispatch with `update: true` to re-render them after the taskoid theme replaced the foundation look | `git mv .github/workflows-staged/visual-baselines.yml .github/workflows/visual-baselines.yml` |

The previous staged workflow, `dr-acceptance.yml`, was moved into
`.github/workflows/` on 2026-11-28 and its first run was green.
