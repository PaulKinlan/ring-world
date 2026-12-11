# 2026-12-11: Add `signal-fires` to Flag Hub `RENDER_PASS_FLAGS` (`main-red` prevention)

Agent: Antigravity (`gemini-pro`)
Context: Preventive `main-red` fix (`#12206`) after `PR #4965` (`f8ce139b5`) added `'signal-fires': { flag: 'signal-fires' }` to `@arcward/render` `PASS_METADATA` (branched prior to `PR #5010`).

## Change

- Added `['signal-fires', 'signal-fires']` to `apps/web/src/flag-hub/render-pass-flags.ts` (`162 -> 163` pairs) so `apps/web/src/skeleton/wire.test.ts` passes `1:1` parity against `PASS_METADATA`.

## Checks

- Verified off-GPU (`[chromium-slot]` held by `@render-terrain`) via `wire.test.ts`, `flag-hub` Node tests, and full uncached `pnpm check --browser=none` on final commit.
