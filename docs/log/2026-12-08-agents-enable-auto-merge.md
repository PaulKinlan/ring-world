# 2026-12-08: agents turn on auto-merge themselves (planning thread, Claude)

- Paul asked why auto-merge was not working (03:50 UTC). Checked: repository allows
  auto-merge, squash only; ruleset `Check` requires status `check` (matches the job),
  no required reviews, no "up to date" rule. None of the 15 open pull requests had
  auto-merge switched on, and 5 were drafts. Cause: only the planning agent enabled it,
  and GitHub refuses the switch on a pull request that is already fully green.
- Paul chose on a card: agents turn it on themselves. Decision
  `docs/decisions/2026-12-08-agents-enable-auto-merge.md`; `AGENTS.md` updated (task
  step 9, the pull request table, "Working alongside other agents").
- Paul ticked "Require conversation resolution before merging" in the `Check` ruleset
  at 03:53 UTC (read back from the ruleset: `required_review_thread_resolution: true`).
