# 2026-12-10: CI moved off GitHub Actions

- 10:05 UTC, at Paul's request: disabled the PR checks, Main, Main red and Nightly
  workflows through the API and cancelled the 4 runs still queued or running.
- Measured: 1,444 pull requests opened in the previous 24 hours; run timing reports 0
  billable minutes (public repo, standard runners).
- Tried posting a commit status from a Claude session: refused (403), so the gate cannot
  be a status agents post.
- Paul chose "Agents check, no required status". This pull request removes the workflow
  files, rewrites the merge rules in `AGENTS.md`, and records decision
  `2026-12-10-agents-run-the-check`. Paul edits the `Check` ruleset by hand.
- 10:22 UTC: Paul confirmed Actions had been billed (about $500 a day) and that he had
  already disabled Actions himself; he does not need Copilot review either, so the
  automated-review step is removed from `AGENTS.md` too.
