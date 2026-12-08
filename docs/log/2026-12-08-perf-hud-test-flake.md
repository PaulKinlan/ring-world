# 2026-12-08 perf-hud dev test flake (#343)

Claude Code (Claude Opus 5.5), from Paul's Claude project.

- Reproduced locally: the test passes run alone (3 of 3) but failed once under a full
  `pnpm check` with every package's browser tests running at once.
- Cause: `?flags=ui-onboarding-and-privacy` mounts `@arcward/ui` after a dynamic import and
  exposes no ready signal. The test polled for `[data-panel="perf-hud"]` for at most
  40 x 15 ms = 600 ms after the first frame; under load the import and mount take longer.
- Fix (test only): wait with `vi.waitFor` (15 s cap, only to stop a real hang, not a budget)
  and print how long the mount took. Measured in a full `pnpm check:all`: 205 ms for the first
  mount in the file (cold import), about 20 ms after that.
- The `GPUPipelineError: A valid external Instance reference no longer exists` lines in the
  CI log come from other skeleton tests' render workers being torn down mid-compile; they are
  noise here, since this test uses fake workers.
- Possible follow-up (not done, outside this file): have the flag expose a `ready` promise so
  tests need not poll.
