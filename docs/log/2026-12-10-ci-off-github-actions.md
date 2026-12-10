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
- Paul asked for the local check to be as efficient as possible. Measured on a 4-core
  container: every Node test (about 8,000) took 4 minutes uncached; 29 files over 10 s
  were a third of that. Running all test packages at once oversubscribed the cores (one
  file went from 18 s to 80 s and a 5 s timeout fired), so tests now run on half the
  cores. Paul chose browser tests only in changed packages. New `tools/check/src/run-check.ts`.
  On this branch (root files changed, so every package's Node tests ran): passed in
  210 s; re-run with nothing changed: 7 s. A per-file time limit was tried and dropped:
  the same file took 18 s or 80 s depending on load, so it would be a flaky gate.
- Browser tests need Playwright's Chromium; where only another build exists, point
  `ARCWARD_CHROMIUM` at it (in Claude's cloud containers:
  `/opt/pw-browsers/chromium-1243/chrome-linux64/chrome`).
