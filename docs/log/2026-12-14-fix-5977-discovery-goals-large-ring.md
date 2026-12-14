# 2026-12-14 — `fix-5977-discovery-goals-large-ring` (#5977)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/fix-5977-discovery-goals-large-ring`
- **Issue:** `#5977` (P1 `found` bug)
- **Owns:** `apps/web/src/tool-dock/**`, `docs/log/2026-12-14-fix-5977-discovery-goals-large-ring.md`

## Root Cause & Fix

1. **Unstartable First Lap check on large rings (`apps/web/src/tool-dock/discovery-catalog.ts` + `discovery-goals.ts` vs `first-lap/model.ts`):**
   - `onFirstLightNext` previously only checked `opts.hasActiveFlag('first-lap')`, so on large rings (`presets.great`, `presets.orbital`, or unbooted `spec: undefined`) where `estimateLapTimes(spec.circumferenceM, spec.spinMps).offer === null` (see `first-lap/model.ts:126, 138, 261`), the post-First-Light prompt still suggested `First Lap`.
   - Extracted pure catalog/eligibility helpers into `apps/web/src/tool-dock/discovery-catalog.ts` (re-exported from `discovery-goals.ts`): added `isFirstLapEligible(spec)` using `@arcward/sim`'s `estimateLapTimes` (`offer !== null` on positive finite `circumferenceM`), `isFlagOptedOut(flags, flag)`, and `resolveNextDiscoveryGoals(input)` which retains `Vista Hunt` when active, omits `First Lap` when ineligible, and falls back to other achievable goals (`Waypoints`, `Lore Decoder`, `Arch Telescope`, or lazy in-page `Waypoints` on live rings where `waypoints` is not opted out) when neither primary goal is available.
2. **Ring switches (`app.onRingChange` & live `app.spec` tracking):**
   - Subscribed to `opts.app?.onRingChange` (cleaned up on `stop()`) and tracked `opts.app?.spec` updates so ring transitions (`great <-> small`) dismiss stale prompts from the prior ring and evaluate subsequent `first-light:next` prompts against the active ring.
3. **Tests (`apps/web/src/tool-dock/discovery-goals.test.ts`):**
   - Added small/great/missing-ring eligibility, fallback goal priority, `-waypoints`/`no-waypoints` opt-out suppression, and `onRingChange` switch tests.

## Checks

- Off-GPU check (`c622427ec`, prior to final `origin/main` merge): `env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` passed in `26 s` (`23/23` repo checks `3.3 s`, `@arcward/web:lint` `1,626` files `0` errors, `typecheck` + `build` `2.24 s`, `@arcward/web:test:node` `430/430` files / `2,527/2,527` tests `19.67 s`, `bundle-budget: passed`, `Workers Builds: arcward: completed / success`).
- Final exact-head strict check (with `origin/main` merged + Metal 3 Playwright Chromium) recorded on PR `#6000` comment.
