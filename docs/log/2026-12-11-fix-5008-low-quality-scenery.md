# Gate 52 High-Only Default Scenery Passes Off on Low Quality (`Closes #5008`)

- **Date:** 2026-12-11
- **Agent / Tool:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/fix-5008-low-quality-scenery`
- **Issue:** `Closes #5008`

## Root Cause

`#4984` enabled 52 scenery render passes (`SCENERY_DEFAULT_FLAGS`) on High quality by default, omitting them only when `startsOnLowQuality(search, requested)` returned `true`. Two Low-quality paths bypassed that gate:

1. **Programmatic / `?quality=low` boot:** `startSkeleton` did not forward `opts.quality` / `opts.preset` to `resolveBrowserDefaultFlags` / `startsOnLowQuality`, and `startsOnLowQuality` checked only `?q=low` (missing `?quality=low` and `opts.quality === 'low'` / `opts.preset === 'low'`).
2. **Runtime `app.setQuality('low')` / `app.setQualityPreset('low')`:** When a session boots at `high` (such as `great-forest-walk` in `bench/harness.ts` or a laptop player accepting "Use lighter graphics" / selecting Low in Options) and switches to Low at runtime, the 52 default scenery passes stayed mounted in the render worker and continued calling `encode(ctx)` every frame (`+1.654 ms` `gpu.frame` regression on `1080p low`, forcing dynamic resolution downscale `1440x810 -> 1248x702`).

## Changes

- **`apps/web/src/skeleton/scenery-defaults.ts`:**
  - Extracted the zero-runtime-import `SCENERY_DEFAULT_FLAGS` (52 pass names), worker-only `SCENERY_HIGH_ONLY_FLAG` (`'scenery-high-only'`) and `SCENERY_EXPLICIT_FLAG_PREFIX` (`'scenery-explicit:'`) markers, `resolveSceneryLowQualityGateFlags()`, and `createLowQualitySceneryGate()`.
  - `createLowQualitySceneryGate()` wraps `pass.encode` (idempotently via `WeakSet<RenderPass>`) only for default-mounted `SCENERY_DEFAULT_FLAGS` passes not explicitly requested via `?flags=<name>`, short-circuiting on line 1 (`0` draws, `0` `writeBuffer` uploads, `0` allocations) whenever `ctx.preset === 'low'` (or `ctx.quality === 'low'` when `preset` is unset), and resuming seamlessly if quality switches back to `medium`/`high`/`ultra`.
- **`apps/web/src/skeleton/low-start.ts`:**
  - Added optional `LowStartQualityOptions` (`quality`, `preset`) and `?quality=low` URL support while preserving explicit non-low override precedence.
- **`apps/web/src/skeleton/wire.ts`:**
  - Re-exported `SCENERY_DEFAULT_FLAGS` from `./scenery-defaults.ts`, forwarded `opts.quality` and `opts.preset` into `resolveBrowserDefaultFlags()`, and appended `resolveSceneryLowQualityGateFlags(requested, defaults)` to `workerFlags` (keeping `address.flags` / URL unchanged).
- **`apps/web/src/integration/worldgen-link.ts`:**
  - Wired `createLowQualitySceneryGate()` into `linkWorldgen().onInit` and `onPasses`, automatically covering both production (`apps/web/src/workers/render-boot.ts`) and benchmark (`apps/web/src/bench/workers/render-boot.ts`) render workers without overlapping `#4977` or `PR #5007`.
- **`apps/web/src/skeleton/low-start.test.ts` & `apps/web/src/skeleton/scenery-defaults.test.ts`:**
  - Added tests verifying boot-time omission (`?q=low`, `?quality=low`, `quality: 'low'`, `preset: 'low'`), runtime `setQuality('low')` skipping of all 52 default scenery passes, explicit `?flags=<scenery>` exemption, idempotency across `onPasses`, resume on `high`, and `linkWorldgen()` integration.

## Verification

- Pre-merge off-GPU check (`9ac0362da`):
  - `pnpm install --frozen-lockfile --prefer-offline && pnpm check --browser=none`
  - `pnpm check passed on 9ac0362da in 40 s` (`0` cached, `4/4` tasks: `@arcward/web` typecheck, biome lint `1109` files clean, `@arcward/web:test:node` `305/305` files / `1,759/1,759` tests, vite build clean; `19/19` repo checks passed).
- Targeted tests (`--repeats 5` on new/modified suites):
  - `apps/web/src/skeleton/low-start.test.ts`: `5/5 × 5` (`4 ms`)
  - `apps/web/src/skeleton/scenery-defaults.test.ts`: `5/5 × 5` (`42 ms`)
  - `apps/web/src/skeleton/wire.test.ts`: `13/13`
  - `apps/web/src/skeleton/bundle-diet.test.ts`: `5/5`
  - `apps/web/src/integration/worldgen-link.test.ts`: `27/27`
- Post-`origin/main` (`49b11fe98`) merge off-GPU check (`e131391d6`): `pnpm check passed on e131391d6 in 35 s` (`--browser=none`, `0` cached, `307/307` files / `1,775/1,775` tests).
- Full uncached workspace + Chromium check (merged onto latest `origin/main` `8ae355f59`, `0` cached):
  - `pnpm install --frozen-lockfile --prefer-offline && pnpm check`
  - **`pnpm check passed on 98e069190 in 80 s`** (`19/19` repo checks `8.3 s`; `@arcward/web:test:node` **`311/311` files / `1,810/1,810` tests** `23.19 s`; `@arcward/web:test:browser` **`chromium-isolated` `105/105` / `298/298`** `28.22 s` + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`** `13.39 s`).
