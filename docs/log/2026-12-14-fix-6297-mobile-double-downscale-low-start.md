# Fix Log: Mobile Double-Downscale Blur, Timestamp-Query Floor Lock & `startsOnLowQuality` Parity (#6297)

**Issue:** #6297
**Author:** `[antigravity render-terrain]`
**Branch:** `antigravity/fix-6297-mobile-double-downscale-low-start`

## Changes Implemented

1. **Mobile Double-Downscaling Floor & DPR Governor Coordination (`packages/render/src/resolve/dynres.ts`, `packages/render/src/frame/hifi-hooks.ts`, `apps/web/src/mobile/quality/apply-tier.ts`):**
   - Added `MOBILE_INTERNAL_FLOOR_PX` (`640 * 480 = 307_200` px) and `applyMobileInternalScaleFloor` (`packages/render/src/resolve/dynres.ts`) invoked from `resolveInternalSize` (`packages/render/src/frame/hifi-hooks.ts`): when `capPixels` is enabled on `'laptop'` for a real mobile/DPR-shrunk backing target (`ow * oh >= 36_000`), `scale` cannot shrink below `Math.min(1, Math.sqrt(MOBILE_INTERNAL_FLOOR_PX / (ow * oh)))`. DPR-reduced phone canvases (e.g. `195x422` at `dpr=0.5`, `351x760` at `dpr=0.9`) stay `1:1` native backing instead of stacking a second `0.60x` internal reduction (`0.30x` CSS blur), while desktop/laptop targets (`>= 1280x720`) and synthetic tiny test canvases (`< 36_000` px) are unchanged.
   - Updated `runResolutionGovernor` (`apps/web/src/mobile/quality/apply-tier.ts`) on coarse-pointer phones (`waitForLowFloor = false`) to track `render.dynres` and `render.tier-heavy` signals and defer mild `20..26 ms` backing DPR shrinks while `DynamicResolution` is still absorbing load before reaching its floor (`dynresAtFloor`), stepping DPR down immediately on `render.tier-heavy` or severe frame misses (`> 26 ms`).
2. **No-Timestamp `DynamicResolution` Upward Recovery (`packages/render/src/resolve/dynres.ts`):**
   - Replaced permanent floor lock when GPU `timestamp-query` is unavailable (`!#gpuSeen`) with cautious recovery after `FALLBACK_UP_MIN_INTERVALS` (`6`) consecutive clean intervals where `p75 <= missedMs * 0.9` (working cleanly on both 60 Hz `16.7 ms` vsync and 120 Hz displays).
   - Added exponential probe-hold backoff (`6 -> 12 -> 24 -> 48` intervals) when stepping up immediately misses a frame, and cleared stale fallback slow samples at floor so prior spikes do not poison recovery windows.
3. **`startsOnLowQuality` Tablet & Saved-Tier Parity (`apps/web/src/skeleton/low-start.ts`):**
   - Extended `LowStartEnv` / `browserLowStartEnv` with `userAgent`, `platform`, `maxTouchPoints`, and `isFallbackAdapter`, aligning `startsOnLowQuality` with `MOBILE_UA_RE`, iPadOS desktop-site (`MacIntel` + `maxTouchPoints > 1`), software fallback adapters, and persisted `'arcward.quality-preset.v1'` choices while keeping explicit overrides / URL params / `no-mobile-quality-tier` intact.
4. **Unit Coverage (`hifi-targets.test.ts`, `dynres.test.ts`, `low-start.test.ts`, `tier.browser.test.ts`):**
   - Added coverage for the mobile double-downscale floor guard + desktop invariance, sustained 60 Hz no-timestamp recovery + failed-probe backoff, tablet/Android desktop-mode/fallback/saved-preset `startsOnLowQuality`, and mild vs floor-confirmed phone DPR governor behavior.

## Verification

- `pnpm exec biome check --write apps/web/src/mobile/quality/ apps/web/src/skeleton/low-start.ts apps/web/src/skeleton/low-start.test.ts packages/render/src/resolve/dynres.ts packages/render/src/resolve/dynres.test.ts packages/render/src/frame/hifi-hooks.ts packages/render/src/frame/hifi-targets.test.ts` — PASS (`13` files).
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/hifi-targets.test.ts src/frame/quality-preset.test.ts src/frame/renderer.test.ts src/resolve/dynres.test.ts src/resolve/pass.test.ts` — PASS (`5/5` files, `72/72` tests).
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/low-start.test.ts src/mobile/quality/governor.test.ts src/quality.test.ts` — PASS (`3/3` files, `47/47` tests).
- `pnpm --filter @arcward/render exec tsc --noEmit && pnpm --filter @arcward/web exec tsc --noEmit` — PASS (`0` errors).
- Stage 1 off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`) — PASS on `1f7361a0c` in `48 s` (`repo checks: passed in 4.7 s`, `7/7` tasks uncached in `43.0 s`, `@arcward/render:test:node` `348/348` / `2539/2539`, `@arcward/web:test:node` `460/460` / `2743/2743`, `bundle-budget: passed`, `0` Chromium).
- Stage 2 strict check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict`) — run on final pushed head (`pnpm check passed on <short sha>` receipt posted on PR #6299).
