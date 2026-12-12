# AGENTS.md: render browser tests that pass alone

- Date: 2026-12-12
- By: Claude Code (Fable 5.2), planning thread

Decision `2026-12-12-render-merge-when-failures-pass-alone` (Paul, card, 2026-12-12 00:13 UTC, recorded with PR 5083) said AGENTS.md's merge rules should state the rule and that the planning thread owns the edit.

Changed: "Running the check" gains the exception (only the `packages/render` browser tests step, every failed file re-run alone once on the same commit, each file named in the check comment, every other step must pass). The "`pnpm check` fails on your branch" bullet points to it, so "do not re-run in the hope it passes" still holds everywhere else.

Checked: `pnpm check` on the branch merged with latest main.
