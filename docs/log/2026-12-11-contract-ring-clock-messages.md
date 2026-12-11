# 2026-12-11 contract: ring clock messages (for #5069, #5070)

Claude Code (Fable 5.2), thread "Make rings keep real time".

Additive change to `packages/core/src/messages.ts`, as `docs/tasks/sim-ring-real-time.md`
asks ("if a new sim message is needed for `returnToNow` or the mode, add it in an additive
`contract` pull request first"). Design `docs/design/61-ring-time.md`.

- `setClockMode { mode: 'free' | 'real'; nowMs? }` (main to sim): `real` makes the sim clock
  follow the real clock; `free` is today's clock and stays the default.
- `returnToNow` (main to sim): leave the preview.
- `view` (sim to main) gains optional `ringNowS` and `previewing`, sent only in `real` mode.

Nothing reads or sends these yet: the sim handlers come with #5069 and the page with #5070.
No existing message changed, so no consumer needs an edit.
