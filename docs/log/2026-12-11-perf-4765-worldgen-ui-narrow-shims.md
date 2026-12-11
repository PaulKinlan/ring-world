# Post-M3 Bare-`/` Cold-Boot Diet: Eliminate 1.16 MB `@arcward/worldgen` & `@arcward/ui` Dynamic Barrel Leaks (`Refs #4765`)

- **Date:** 2026-12-11
- **Agent / Tool:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/perf-4765-post-m3-cold-boot-diet`
- **Issue:** `Refs #4765`

## Root Cause

Profiling `apps/web/dist/` after `PR #5004`, `#4955`, `#4957`, `#4969`, and `#4984` revealed that the single largest bare-`/` cold-boot JS payload was `src-D87y6Px3.js` (`613.81 kB` raw / `224.38 kB` gz, pulling a **`42`-chunk `1,159.67 kB` raw / `459.29 kB` gz** static closure including `packages/worldgen/src/worker.ts`, `terrain/job.ts`, `water/job.ts`, `overview/job.ts`, `life/placement/`, and all 28 worldgen generator profiles) on the **main thread** for every visitor — including phones / Low quality via `first-light`.

The entire monolith existed because 8 non-test modules still issued bare dynamic namespace `import('@arcward/worldgen')` calls (`audio/world-probe-fallback.ts`, `audio/stings-boot.ts`, `fast-travel/boot.ts`, `flight-autopilot/boot.ts`, `instant-class-switch/swap.ts`, `models/boot.ts`, `underground-caves/boot.ts`, `worldgen-notable-features/boot.ts`), defeating Rolldown tree-shaking across all 36 static `@arcward/worldgen` callers. In addition, `flags/ui-adaptive-scrim.ts` (`defaultEnabled: true`) and `audio/soundscape-boot.ts` still issued bare `import('@arcward/ui')` calls to read three 25-byte event/dataset string constants.

## Changes

- **Narrow `@arcward/worldgen` re-export shims (zero `worker.ts`, zero `job.ts`, zero non-default generators):**
  - `apps/web/src/shared/worldgen-height-shim.ts` (`heightAt`, `ringContext`) -> used by `audio/stings-boot.ts` (replacing redundant `getWorldGenerator` lookup because `heightAt(ctx, ...)` already dispatches to `resolveNonDefaultGenerator(ctx.spec)`), `fast-travel/boot.ts`, and `flight-autopilot/boot.ts`.
  - `apps/web/src/audio/world-probe-fallback-shim.ts` (11 acoustic/hall probe exports) -> used by `audio/world-probe-fallback.ts`.
  - `apps/web/src/underground-caves/worldgen-shim.ts` (6 cave probe exports) -> used by `underground-caves/boot.ts`.
  - `apps/web/src/models/worldgen-sites-shim.ts` (`modelSitesFor`) -> used by `models/boot.ts` (sync fallback only).
  - `apps/web/src/instant-class-switch/worldgen-ground-shim.ts` (`groundFor`, `ringContext`) -> used by `instant-class-switch/swap.ts`.
  - `apps/web/src/worldgen-notable-features/worldgen-features-shim.ts` (`featuresNear`, `ringContext`) -> used by `worldgen-notable-features/boot.ts`.
- **Eliminated bare `import('@arcward/ui')` leaks:**
  - `apps/web/src/flags/ui-adaptive-scrim.ts`: exported `SCRIM_LUMINANCE_EVENT` and `SCRIM_LUMINANCE_DATASET_KEY` inline (eliminating a bare-`/` dynamic chunk fetch).
  - `apps/web/src/audio/soundscape-boot.ts`: exported `SOUNDSCAPE_BOOT_CUE_EVENT` inline.
  - `apps/web/src/skeleton/ui-radiogroup-shim.ts`: narrow re-export shim (`wireRadioGroup`) replacing the bare `import('@arcward/ui')` added to `apps/web/src/skeleton/bare-launchers.ts` in `PR #5024` (caught automatically by our extended `bundle-diet.test.ts` guard upon merging `origin/main`).
- **Permanent regression guard (`apps/web/src/skeleton/bundle-diet.test.ts`):**
  - Pinned `SCRIM_LUMINANCE_EVENT`, `SCRIM_LUMINANCE_DATASET_KEY`, and `SOUNDSCAPE_BOOT_CUE_EVENT` strictly equal (`toBe`) against `@arcward/ui`.
  - Extended the bare dynamic namespace import guard from `audio|light` to **`audio|light|render|sim|ui|worldgen`** across every non-test file under `apps/web/src/`.

## Measurements (`pnpm --filter @arcward/web build`, apples-to-apples vs `origin/main` `b91d123a9`)

| Metric | Before (`b91d123a9`) | After | Delta |
| --- | ---: | ---: | ---: |
| `@arcward/worldgen` main-thread barrel closure (`src-D87y6Px3.js`) | `42` chunks, `1,159.67 kB` raw / `459.29 kB` gz | **`0` chunks, `0.00 kB` (eliminated)** | **`-1,159.67 kB` raw / `-459.29 kB` gz (`-100%`)** |
| Chunks `> 500 kB` raw (Vite warning) | `1` (`src-D87y6Px3.js`, `613.81 kB`) | **`0`** (largest: `worldgen-boot` worker `414.36 kB`) | **`-1` warning (`0` remaining)** |
| `index.html` static entry closure | `44` chunks, `417.65 kB` raw / `145.23 kB` gz | **`13` chunks, `405.82 kB` raw / `135.07 kB` gz** | **`-31` chunks, `-11.83 kB` raw / `-10.16 kB` gz (`-7.0%`)** |
| `first-light` cold-boot closure | `47` chunks, `1,200.81 kB` raw / `476.77 kB` gz | **`11` chunks, `366.81 kB` raw / `143.18 kB` gz** | **`-834.00 kB` raw (`-69.5%`) / `-333.59 kB` gz (`-70.0%`)** |
| `fauna` cold-boot closure | `74` chunks, `1,386.84 kB` raw / `549.86 kB` gz | **`35` chunks, `649.46 kB` raw / `252.38 kB` gz** | **`-737.38 kB` raw (`-53.2%`) / `-297.48 kB` gz (`-54.1%`)** |
| `models/boot.ts` cold-boot closure | `14` chunks, `272.74 kB` raw / `106.63 kB` gz | **`4` chunks, `169.91 kB` raw / `64.70 kB` gz** | **`-102.83 kB` raw (`-37.7%`) / `-41.93 kB` gz (`-39.3%`)** |
| **Bare `/` LOW (phone / `?q=low`) combined union** | **`149` chunks, `2,351.37 kB` raw / `852.31 kB` gz** | **`89` chunks, `1,457.36 kB` raw / `492.22 kB` gz** | **`-60` chunks, `-894.01 kB` raw (`-38.0%`) / `-360.09 kB` gz (`-42.2%`)** |
| **Bare `/` HIGH (desktop) combined union** | **`184` chunks, `2,788.79 kB` raw / `1,016.17 kB` gz** | **`133` chunks, `2,120.20 kB` raw / `744.24 kB` gz** | **`-51` chunks, `-668.59 kB` raw (`-24.0%`) / `-271.93 kB` gz (`-26.8%`)** |

## Verification

- Targeted Node suites (`13/13` files, `92/92` tests PASS in `4.42 s`): `bundle-diet.test.ts`, `audio-stings.test.ts`, `audio-soundscape.test.ts`, `underground-caves.test.ts`, `flight-autopilot.test.ts`, `models/*`, `fast-travel.test.ts`, `instant-class-switch/*`, `world-probe-worker.test.ts`, `runtime-boot.test.ts`; plus 5× repeats of `bundle-diet.test.ts` + `bare-launchers.test.ts` (`11/11` PASS) after adding `ui-radiogroup-shim.ts`.
- Full `[chromium-slot]` uncached `pnpm check` (`aaf791727`, `0` cached browser): **`pnpm check passed on aaf791727 in 103 s`** (`19/19` repo checks, `@arcward/web:lint` `1,206` files, `typecheck`, `build` `2,582` modules with `0` chunks `> 500 kB`, `@arcward/web:test:node` `323/323` PASS, `@arcward/web:test:browser` `chromium-isolated` `110/110` / `338/338` PASS + `vitest.copy.config.ts` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)` PASS).
- Added `timeout: 15_000` (matching line 186) to `vi.waitFor` panel queries in `apps/web/src/flags/audio-soundscape.browser.test.ts` after removing the redundant `import('@arcward/ui')` pre-warm from `audio/soundscape-boot.ts` surfaced a `1,000 ms` cold Vite transform race on `ui-onboarding-and-privacy`.
