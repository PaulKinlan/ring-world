# 2026-12-11 — `#5211` Send the season look to the renderer and add it to the year dial (`web-season-look`)

**Tool / model:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
**Issue:** `#5211` (`Closes #5211`)
**Branch:** `antigravity/feat-5211-web-season-look`
**Owns:** `apps/web/src/season-look/**`, `apps/web/src/flags/web-season-look.ts`, `apps/web/src/year-scrub/sampler.ts`, `apps/web/src/year-scrub/render-bridge.ts`
**Status:** Staged Draft PR (uses temporary mirror `apps/web/src/season-look/channel-mirror.ts` matching `PR #5240` `#5207` `render-season-look` exports `SeasonLookTarget`, `RenderWorkerHooks.onSeasonLook`, `blendSeasonLook`, and `seasonLookChannel`; delete mirror and swap imports directly to `@arcward/render` once `PR #5240` merges). Also filed `#5258` (`composeLazyRenderWorkerBridges` forwarding/replaying `onSeasonLook` in `apps/web/src/workers/render-bridges-lazy.ts`).

## What changed

1. **Flag registration (`apps/web/src/flags/web-season-look.ts`, `web-season-look.test.ts`, `README.md`):**
   - Registered `season-look` (`task: 'web-season-look'`), off by default, handing the render worker one private `{ __arcwardSeasonLookPort: true, port }` MessagePort and lazy-loading `../season-look/boot.ts` (zero eager bytes on bare `/`).
   - Updated `README.md` via `pnpm --filter @arcward/web flags:doc`.
2. **Main-thread sampler, easer, and boot (`apps/web/src/season-look/{sampler,easing,boot}.ts`):**
   - `sampler.ts`: computes `SeasonLook` at `(spec, pos, timeS)` using `@arcward/worldgen`'s `deriveSeasonCycle`, `seasonPlaceInto`, and `seasonLookInto` with ring-safe `sNorm`/`uNorm` wrapping matching `weatherInto`.
   - `easing.ts`: allocation-free exponential easing (`SEASON_LOOK_EASE_S = 3 s`) wrapping season phase the short way around the circle via `blendSeasonLook` and suppressing redundant posts once converged.
   - `boot.ts`: samples at most once per second (`SEASON_LOOK_SAMPLE_INTERVAL_S = 1 s`), resamples & snaps immediately on teleport (`>= 500 m` or `> 8` tiles), ring change, or reduced motion, sends neutral once and closes cleanly on `stop()`, and never writes storage or sends messages to the sim.
3. **Render-worker bridge (`apps/web/src/season-look/render-bridge.ts`, `channel-mirror.ts`):**
   - Auto-discovered via `__arcwardSeasonLookPort` (`resolveBridgePathForPortMessage` -> `../season-look/render-bridge.ts`).
   - Sanitizes incoming payloads (`Object.hasOwn` + `@arcward/core`'s `sanitizeSeasonLook`), buffers looks arriving before `onSeasonLook`, and resets to neutral on `onRing`.
4. **Year dial integration (`apps/web/src/year-scrub/sampler.ts`, `apps/web/src/year-scrub/render-bridge.ts`):**
   - `sampler.ts`: populates `seasonLook` across all 24 keyframes using `seasonPlaceInto` + `seasonLookInto`.
   - `render-bridge.ts`: sanitizes `seasonLook` (`sanitizeYearSeasonLook`), attaches `seasonLookChannel` on `onSeasonLook` (preserving live `normal` across `onPasses` rebuilds), blends keyframes during preview, and restores the latest live look on `leave`.
5. **Tests (`apps/web/src/season-look/season-look.test.ts`, `apps/web/src/flags/web-season-look.test.ts`):**
   - Verifies deterministic sampling + Rule-9 CPU budget (`< 0.05 ms/sample`), short-way phase easing, 1/s cadence + teleport/ring snap + neutral-once on `stop()`, render-bridge auto-discovery & payload sanitization, and year-scrub keyframe sampling + `seasonLookChannel` hold/blend/restore.

## Checks run

- `pnpm --filter @arcward/web flags:doc` — PASS
- `pnpm --filter @arcward/web lint` (`biome check .`) — PASS (`1,328` files, `0` warnings)
- `pnpm --filter @arcward/web typecheck` — PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/season-look/season-look.test.ts src/flags/web-season-look.test.ts src/year-scrub/render-bridge.test.ts src/skeleton/flags-doc.test.ts src/skeleton/bundle-diet.test.ts` — PASS (`5/5` files, `23/23` tests in `2.48 s`)
- `pnpm check --browser=none` — PASS
- Chromium browser tests & Cloudflare preview check with `?flags=season-look,year-scrub,photo-mode` — pending `PR #5240` (`#5207`) + `#5258` + `[chromium-slot]`.

## Post-`PR #5240` Unblock (`origin/main` `5114f4ef3`)

- Deleted temporary `apps/web/src/season-look/channel-mirror.ts`.
- Switched `apps/web/src/season-look/{easing.ts,render-bridge.ts,season-look.test.ts}` and `apps/web/src/year-scrub/render-bridge.ts` directly to `@arcward/render` (`blendSeasonLook`, `seasonLookChannel`, `SeasonLookTarget`, `RenderWorkerHooks`).
- Regenerated `README.md` via `pnpm --filter @arcward/web flags:doc` against `origin/main` (`5114f4ef3`).
- Verified off-GPU `TURBO_FORCE=true pnpm check --strict --browser=none` (`0` cached); awaiting `PR #5284` (`#5258`) + `[chromium-slot]` browser run before marking Ready.
