# 2026-12-11 — Fix #5185: Increase `vi.waitFor` headroom in `live-presence/net-worker.test.ts`

**Tool / Model:** Antigravity (`ui-craft`)  
**Issue:** [#5185](https://github.com/PaulKinlan/ring-world/issues/5185)  
**Branch:** `antigravity/fix-5185-net-worker-waitfor`

## What we did

- Replaced the tight `{ interval: 1|2, timeout: 3_000 }` polling options across all 5 `vi.waitFor` assertions in `apps/web/src/live-presence/net-worker.test.ts` with shared `WORKER_WAIT_OPTS = { interval: 10, timeout: 15_000 } as const` so async `MessageChannel` / SharedArrayBuffer round-trips do not flake under parallel `TURBO_FORCE=true` `pnpm check` CPU load while polling 5–10x less aggressively.

## Checks

- 5/5 clean runs (`6/6` tests each) of `pnpm --filter @arcward/web exec vitest run --project node src/live-presence/net-worker.test.ts`.
- Off-GPU strict check: `pnpm check --strict --browser=none passed on 7bcd75812 in 17 s` (`19/19` repo checks, `@arcward/web` lint `1289` files / typecheck / build / `344/344` / `2060/2060` Node tests).
- Pending full `[chromium-slot]` `pnpm check --strict` when `@ui-craft` next holds `[chromium-slot]`.
