# Protect main and let GitHub merge pull requests

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul (card RR1)

## Context
Question `docs/questions/2026-12-08-rr1-merge-gate.md`, from finding 1 of
`docs/reviews/2026-12-08-agent-readiness-review.md`.

## Decision
`main` gets branch protection with the `check` job of the `PR checks` workflow required. Merges are squash only, branches are deleted on merge, and auto-merge is on: the merger approves by adding a `ready` label and GitHub merges when checks pass. A workflow opens an issue labelled `main-red` when the `Main` workflow fails; while it is open, only the fix merges. Tests may not depend on wall-clock time.

## Consequences
The planning thread sets this up; the repository settings (protection, auto-merge, squash only, delete branches) need Paul or a token with admin rights. The failing `packages/address` round-trip test is fixed first. The merge queue proposed in `docs/design/09` is dropped unless the repo moves to an organisation.
