# 2026-12-13 — Fix `#5717`: Respect `?flags=no-season-look` During `year-scrub` Dial Preview

- **Tool / Model:** `[antigravity gemini-4-neon-high]`
- **Issue:** `#5717` (`year-scrub ignores ?flags=no-season-look during winter dial preview`)
- **Branch:** `antigravity/fix-5717-year-scrub-respect-no-season-look`

## Root Cause

`apps/web/src/year-scrub/render-bridge.ts` unconditionally registered `seasonLookChannel` on `Renderer.setSeasonLook(...)` and forwarded `YearKeyframe.seasonLook` over `__arcwardYearScrubPort` whenever the year dial moved — even when `?flags=no-season-look`, `-season-look`, `no-living-ring`, `no-render-hifi`, or `lowStart` had disabled `season-look`. As a result, winter dial previews still rendered bare winter branches and snow-covered highlands under `?flags=no-season-look`.

## Fix

1. **`apps/web/src/flags/web-year-scrub.ts`:**
   - Added `isSeasonLookPreviewAllowed(workerFlags, addressFlags)` checking explicit `no-season-look` / `-season-look`, umbrella opt-outs (`no-living-ring`, `-living-ring`, `no-render-hifi`, `-render-hifi` without explicit `season-look`), and `startSkeleton`'s resolved `opts.workerFlags` (`lowStart`).
   - Captures `opts.workerFlags` in `configure(opts)` and passes `seasonLookEnabled` into `attachYearScrub(app, { renderPort, seasonLookEnabled })`.
2. **`apps/web/src/year-scrub/boot.ts`:**
   - Added optional `seasonLookEnabled?: boolean` (defaulting to `!isSeasonLookDisabledByAddress(app.address?.flags)` for direct callers).
   - When `seasonLookEnabled === false`, strips `seasonLook` from emitted keyframes and forwards `seasonLookEnabled: false` to `sender.keyframes(...)`.
3. **`apps/web/src/year-scrub/render-bridge.ts`:**
   - Carries optional `seasonLookEnabled?: boolean` on the `keyframes` port payload (default `true` for backward compatibility).
   - Skips registering `seasonLookChannel` in `build()` whenever `seasonLookEnabled === false`, guaranteeing `Renderer.setSeasonLook(...)` is never invoked during dial preview while preserving ecology & weather scrubbing.
4. **Regression Tests (`apps/web/src/flags/web-year-scrub.test.ts`, `apps/web/src/year-scrub/render-bridge.test.ts`):**
   - Verified flag/umbrella/`lowStart` gating matrix and confirmed `setSeasonLook` receives `0` calls when `seasonLookEnabled: false` while still updating when `seasonLookEnabled: true`.

## Verification (Part-1 — Zero Chromium)

- `TURBO_FORCE=true pnpm check --strict --browser=none`: recorded on committed HEAD.
