# Staged workflows

The agent token has no `workflow` scope, so agents stage workflow files here
under the name they will have in `.github/workflows/`, and the owner moves them
into place. `.github/workflows/` already exists, so move the file, not this
directory.

No workflow is staged right now. The last one, `dr-acceptance.yml`, was moved
into `.github/workflows/` on 2026-11-28 and its first run was green.
