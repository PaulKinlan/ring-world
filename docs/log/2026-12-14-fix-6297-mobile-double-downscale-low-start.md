# Fix Log: Mobile Double-Downscale Blur, Timestamp-Query Floor Lock & `startsOnLowQuality` Parity (#6297)

**Issue:** #6297
**Author:** `[antigravity render-terrain]`
**Branch:** `antigravity/fix-6297-mobile-double-downscale-low-start`

## Owned Scope

- `apps/web/src/mobile/quality/**`
- `apps/web/src/skeleton/low-start.ts` (and `low-start.test.ts`)
- `packages/render/src/resolve/dynres.ts` (and `dynres.test.ts`)
- `packages/render/src/frame/hifi-hooks.ts` (and `hifi-targets.test.ts` / `quality-preset.test.ts`)

## Plan

1. Coordinate `mobile-quality-tier` (`apps/web/src/mobile/quality/apply-tier.ts`) and `resolveInternalSize` / `clampInternalScale` (`packages/render/src/frame/hifi-hooks.ts`) so backing DPR reduction does not multiplicatively double-downscale `internalScale` below the intended mobile pixel floor (and lifts `internalScale` or bounds governor `minScale` cleanly against `QUALITY_TIERS.laptop.internalScaleMin`).
2. Add bounded, non-oscillating upward recovery in `DynamicResolution` (`packages/render/src/resolve/dynres.ts`) when `timestamp-query` is unavailable, using `frameIntervalMs` sustained comfortably under budget with backoff if the step triggers a missed frame.
3. Align `startsOnLowQuality` / `browserLowStartEnv` (`apps/web/src/skeleton/low-start.ts`) with `MOBILE_UA_RE`, `QUALITY_PRESET_STORAGE_KEY === 'low'`, and software fallback checks without adding heavyweight bundle dependencies.
4. Add unit coverage for all three fixes and run Stage 1 checks (`pnpm check --strict --browser=none`) first, followed by Stage 2 `[chromium-slot]`.
