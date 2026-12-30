# Staged workflows

The agent token has no `workflow` scope, so agents stage workflow files here
under the name they will have in `.github/workflows/`, and the owner moves them
into place. `.github/workflows/` already exists, so move the file, not this
directory.

| Workflow | Staged by | What it does | Move command |
|---|---|---|---|
| `visual-baselines.yml` | M2 PR 1 (theme shell, [UI direction §10](../../docs/design/ui-direction.md#10-implementation-slicing-story-sized-prs)) | Renders the `visual/` baselines on the linux runner (ADR-0008); dispatch with `update: true` to re-render them after the taskoid theme replaced the foundation look | `git mv .github/workflows-staged/visual-baselines.yml .github/workflows/visual-baselines.yml` |
| `apple.yml` | M4-01 ([ADR-0020](../../docs/decisions/0020-native-clients.md)), M4-19 | On a `macos-26` runner: archive script syntax and dry-run checks (no signing or secrets), G-SPM and G-MAC on pull requests touching `apple/**` or the contract document; adds G-IOS on manual dispatch. Never a required check | `git mv .github/workflows-staged/apple.yml .github/workflows/apple.yml` |
| `selfhost.yml` | [#78](https://github.com/coderoadpl/taskoid/issues/78) | Publishes the Compose app below the Linux ephemeral range and uses the same origin for readiness and CLI smoke | `mv .github/workflows-staged/selfhost.yml .github/workflows/selfhost.yml` |
| `dr-acceptance.yml` | [#78](https://github.com/coderoadpl/taskoid/issues/78) | Uses the same safe app port and origin before backup and after restore, and adds `dr-way-back-pg17` to rehearse restoring a PostgreSQL 17 dump onto a fresh volume while keeping `taskoid_pgdata` untouched | `mv .github/workflows-staged/dr-acceptance.yml .github/workflows/dr-acceptance.yml` |
| `release-image.yml` | [k8s runbook §9](../../ops/k8s/README.md#9-image-supply-chain-and-promotion) | Once `check`, `smoke`, `e2e` and `docker-smoke` are green on a commit that was the tip of `main` when the run was triggered, pushes `ghcr.io/coderoadpl/taskoid:<commit>` and attests the digest; the digest is in the run summary. A commit overtaken before the trigger gets no image; a merge that lands after it does not stop the run. An existing image is verified and reported, never overwritten. Manual dispatch covers the tip at dispatch time | `git mv .github/workflows-staged/release-image.yml .github/workflows/release-image.yml` |
