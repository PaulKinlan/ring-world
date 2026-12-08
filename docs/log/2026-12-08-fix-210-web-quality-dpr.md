# 2026-12-08 — Fix #210 (`web: ?q=low|high quality tier and offscreen DPR cap`)

- **Tool / model:** Antigravity (Gemini 4 Neon High)
- **Issue:** #210 (`found`, `size-S`)
- **Branch:** `antigravity/fix-210-web-quality-dpr`

## What changed

1. **`apps/web/src/quality.ts`** (new pure module):
   - `MAX_DPR_HIGH = 2` and `MAX_DPR_LOW = 1.5` cap the offscreen WebGPU framebuffer DPR while leaving HTML/CSS overlay text sharp at native pixels.
   - `parseQualityParam(search)` parses `?q=low|high` case-insensitively and ignores invalid values.
   - `resolveQuality(search, override)` resolves initial quality from `AppOptions.quality`, `?q=low|high`, or default `'high'`, tracking whether `?q=` should be preserved in canonicalized URLs.
   - `effectiveDpr(rawDpr, quality)` normalizes invalid/non-positive DPR values to `1` and clamps to `MAX_DPR_LOW` (`1.5`) or `MAX_DPR_HIGH` (`2`).
   - `scaledCanvasSize(cssWidth, cssHeight, rawDpr, quality, deviceBox)` preserves pixel-exact `devicePixelContentBoxSize` when uncapped and scales proportionally by `dpr / raw` when capped, ensuring fragment work actually drops on 2× laptops at `low` and 3× mobile displays at `high`/`low`.
2. **`apps/web/src/app.ts`**:
   - Added `quality?: Quality` and `dpr?: number` (test override) to `AppOptions`, plus `readonly quality: Quality` and `setQuality(quality: Quality): void` to `App`.
   - Replaced hardcoded `quality: 'high'` in `obs` hub context and render `init` with the resolved quality tier, and passed capped `effectiveDpr(...)` in render `init` and every `watchSize` `resize` message.
   - Preserved explicit `?q=low|high` across `history.replaceState` URL updates alongside `?telemetry=`, and updated `?q=` / re-emitted capped `resize` when `app.setQuality(q)` switches tiers at runtime.
3. **`apps/web/src/index.ts`**:
   - Exported the quality & DPR helper API from `@arcward/web`.
4. **Tests (`apps/web/src/quality.test.ts`, `apps/web/src/app.browser.test.ts`)**:
   - Unit tests covering `?q=` parsing, tier resolution, DPR caps/guards, and proportional `deviceBox` scaling.
   - Browser tests verifying `?q=low` + `dpr: 3` -> render `init` (`quality: 'low', dpr: 1.5`) and `resize` (`480×300, dpr: 1.5`), URL preservation, runtime `app.setQuality('high')` -> `setQuality` + `640×400, dpr: 2`, and invalid `?q=ultra` fallback to `'high'` with `dpr: 2`.

## Verification

- `pnpm --filter @arcward/web test` (both cross-origin-isolated and copy-fallback Vitest runs on Chromium + Apple Metal 3):
  - Isolated suite: all unit (`quality.test.ts` 4/4, `world.test.ts` 8/8, `bench.test.ts` 6/6, `url-sync.test.ts` 2/2, `dev/*.test.ts` 6/6) + browser (`app.browser.test.ts` 8/8, `skeleton.browser.test.ts`, `bench.browser.test.ts`) PASS.
  - Copy-fallback suite: 3/3 files, 15/15 tests PASS.
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit` app + node): PASS.
- `pnpm --filter @arcward/web lint` (`biome check .`): PASS (46 files, 0 errors).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files`.

## Review follow-up

- Fixed pre-existing double-DPR multiplication in `watchSize` -> `Renderer.resize`: `scaledCanvasSize` now returns CSS-equivalent `{ width, height }` (`deviceBox / rawDpr` when `devicePixelContentBoxSize` is present, else `cssWidth / cssHeight`) alongside capped `dpr`, so `Renderer.resize`'s `Math.round(width * dpr)` produces the exact capped framebuffer dimensions (`480×300` on `low`, `640×400` on `high` for a `320×200` CSS canvas at `dpr: 3`), verified directly against a real `Renderer` + `OffscreenCanvas` in `app.browser.test.ts`.
- Updated `app.setQuality(q)` to record `keptQuality = quality` and update `?q=` via `history.replaceState` even when the page started without an explicit `?q=` param.
- Routed benchmark callers (`apps/web/src/bench/harness.ts` and `apps/web/src/bench/entry.ts`) through `app.setQuality(...)` instead of raw `app.render.send({ type: 'setQuality' })` so low-tier benchmarks and screenshots also exercise the `1.5` DPR cap (verified in `bench.browser.test.ts`).

## Notes

- Item 3 of #210 (an interactive Low/High button in `@arcward/ui`) lives outside `apps/web` and now has `app.setQuality(q)` ready to wire in `m1-integration` / UI follow-up.
