# Staged workflows

The agent token has no `workflow` scope, so agents stage workflow files here
under the name they will have in `.github/workflows/`, and the owner moves them
into place. `.github/workflows/` already exists, so move the file, not this
directory.

| File | Story | Move |
|---|---|---|
| `dr-acceptance.yml` | US-022 restore drill (PRD §12.6, NFR-9) | `git mv .github/workflows-staged/dr-acceptance.yml .github/workflows/dr-acceptance.yml` |

After the move, run it once from the Actions tab (`workflow_dispatch`) and check
the job summary line `Restore drill: <n>s from destroy to a green smoke`. That
first green run is the only evidence for the compose backup service and the
fresh-stack restore; until then both are unverified.
`dr-acceptance` is a scheduled and path-filtered drill, not a required pull
request check.
