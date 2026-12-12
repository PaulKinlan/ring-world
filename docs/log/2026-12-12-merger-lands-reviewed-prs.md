# Authors stop at ready; a dedicated merger lands reviewed PRs — 2026-12-12

[fleet docs qwen4-max]. Paul-authorized via ring-world coord, 2026-12-12 17:57 UTC
(issue #5350, PR #5351). Quoted authorization: "author stops at ready-for-review;
dedicated merger squash-merges after current-head GitHub review explicitly verdicting
correctness, performance, security, no open main-red, all threads resolved; nobody
merges own PR."

## What I did

- Wrote decision record `docs/decisions/2026-12-12-merger-lands-reviewed-prs.md`
  (accepted, Paul). It changes the author-merges clause of
  `2026-12-10-agents-run-the-check`, the self auto-merge of
  `2026-12-08-agents-enable-auto-merge`, and the self-merge clause of expansive
  unblocking item 1 as codified in AGENTS.md. The check-running rule and the render
  pass-alone exception stay; the merger applies them. Historical records untouched.
- Edited only the merge-process statements in `AGENTS.md`: short version item 4;
  "Running the check" intro ("about to merge" -> "about to mark ready"); step 9 (new
  independent-review bullet, author stops at `ready`, no auto-merge); lifecycle table
  rows Ready / Merge it (now the merger's row, with the current-head review verdict
  naming correctness, performance and security) / After it lands (push-after-ready
  needs a fresh check and verdict; contract PRs prioritized by the merger, not
  self-auto-merged); the planning-agent bullet (sweeps to the merger instead of
  merging); the "To get merged" bullet; expansive item 1 (mark ready, merger lands).
- Nothing else changed: no task files, no design sections, no other docs.

## What I checked

- `rg` for remaining author-merge statements in AGENTS.md ("merge your own",
  "merge yourself", "auto-merge"): only the new prohibitions remain.
- The render pass-alone exception wording is passive ("the pull request may merge")
  and stays valid under the merger; its comment format is unchanged.
- `pnpm check` on the committed tree (recorded on the PR).
- Cross-family review requested on the PR; per the new rule the author stops at
  ready-for-review and the dedicated merger lands it. This PR follows the new process
  itself.

## Left unfinished

Nothing in scope. The merger lane's own prompt/tooling already matches this process
(it watches fleet PRs and lands them); no fleet-tooling change is part of this PR.
