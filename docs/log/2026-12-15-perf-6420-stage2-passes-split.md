# Log: 2026-12-15 — Split Stage-2 & mobile-dropped passes out of Frame-1 `default-passes` (#6420)

- **Issue:** Closes #6420 (under #5374 #2/#3/#4)
- **Branch:** `antigravity/perf-6420-stage2-passes-split` (from `origin/main@764b60de7`)
- **Author:** `[antigravity render-taa]`

## Context

`packages/render/src/frame/boot-stages.ts` (#6353) already defers secondary render passes past Frame 1 on `Renderer`, mounting only `STAGE1_BOOT_PASS_IDS` (`terrain`, `water`, `horizon-skirt`, `atmosphere-hifi`, `atmo-hifi-apply`, `hifi-sky`, `resolve`, `post`) before the first frame paints. However, `packages/render/src/frame/default-passes.ts` still statically bundled all 35 `DEFAULT_BOOT_PASS_IDS` into one `2,496,465 B` raw (`747,431 B` gz9) chunk loaded synchronously during `Renderer.#runSetup`.

Of those 35 bundled passes:
- 8 are Stage-1 Frame-1 core (`~949 KB` source share).
- 13 are Stage-2 `m15-hifi` passes (`dropOnLowStart: false`, only needed after Frame 1).
- 14 are Stage-2 `living-ring`, `world-objects`, `scenery`, or `bare-root-lazy` passes (`dropOnLowStart: true` or `inSkeletonDefaults: false`), deferred past Frame 1 on desktop and omitted entirely on mobile / `?q=low`.

## Changes

1. **3-way bundle split (`packages/render/src/frame/`):**
   - `default-passes.ts`: trimmed to the 8 Stage-1 Frame-1 passes (`atmo-hifi-apply`, `atmosphere-hifi`, `hifi-sky`, `horizon-skirt`, `post`, `resolve`, `terrain`, `water`).
   - `stage2-hifi-passes.ts` (new): bundles the 13 Stage-2 `m15-hifi` passes (`ambient`, `clouds`, `contact-shadows`, `groundcover`, `micro-life`, `prepass`, `reflections`, `scene-copy`, `shadows`, `sky-delighters`, `surfaces`, `trees`, `waterfalls`).
   - `stage2-world-passes.ts` (new): bundles the 14 Stage-2 `living-ring` / `world-objects` / `scenery` / `bare-root-lazy` passes (`arch-optics`, `building`, `caves-lighting`, `digging`, `echo-stones`, `ecology`, `fauna`, `habitat-lights`, `hero-landmarks`, `models`, `underground-caves`, `weather`, `world-markings`, `world-screens`), which are never imported on mobile / low-start.
   - `passes-lazy.ts`: preserves `DEFAULT_BOOT_PASS_IDS`, adds `STAGE1_DEFAULT_PASS_IDS` / `STAGE2_HIFI_PASS_IDS` / `STAGE2_WORLD_PASS_IDS`, and wires `PASS_LOADERS` via shared `makeBundledPassLoaders` to cached dynamic `import()` promises for each bundle.
   - Verified `Renderer` (`renderer.ts`), `uniforms.ts`, `hifi-hooks.ts`, `nextgen-hooks.ts`, `resolve/**`, and `craft-slipstream/**` needed zero changes: `captureOneShot()` / `whenPassesSettled()` await `Stage2BootScheduler.waitUntilSettled()`, which awaits `#mountAdditionalPassesTracked` -> `loadPassSlot()` -> dynamic `import()` of the Stage-2 chunks.
2. **Stage-2 shared chunk isolation (`apps/web/vite.config.ts`):**
   - Added `RENDER_STAGE2_SHARED_GROUP` (`render-stage2-shared`, priority 17) above `RENDER_SHARED_GROUP` (priority 15) so Stage-2/opt-in shared modules (`models`, non-Stage-1 `shadows/*`, `sky-delighters`, `micro-ecology`, `shader-debug`, etc.) do not pool into `render-shared` (which `render-boot` statically imports on Frame 1), keeping `render-boot`, `render-shared`, and `default-passes` free of static `render-stage2-shared` imports.
3. **Tests (`packages/render/src/frame/passes-lazy.test.ts`):**
   - Verified partition disjointness and parity against `DEFAULT_BOOT_PASS_IDS` and `STAGE1_BOOT_PASS_IDS`.
   - Verified `lowStart` bare-root flags never enable any `STAGE2_WORLD_PASS_IDS` pass and `partitionBootSlots` never places any Stage-2 pass into Stage-1 slots.
   - Verified mocked dynamic import isolation: Stage-1 imports only `default-passes.ts`; low-start Stage-2 imports `stage2-hifi-passes.ts` and never `stage2-world-passes.ts`; desktop Stage-2 loads `stage2-world-passes.ts` on demand.

## Measurements (`pnpm --filter @arcward/web build`, Node `vm.SourceTextModule` median over 21 cold parses)

| Chunk | Before raw / gz9 | Before parse | After raw / gz9 | After parse | Delta gz9 / parse |
| --- | --- | --- | --- | --- | --- |
| `default-passes` (Stage 1) | `2,496,465 B` / `747,431 B` | `20.94 ms` | `990,236 B` / `283,928 B` | `6.54 ms` | **`-463,503 B` (`-62.0%`) / `-14.40 ms` (`-68.8%`)** |
| `render-boot` | `266,348 B` / `90,639 B` | `3.20 ms` | `266,875 B` / `90,725 B` | `3.08 ms` | `+86 B` / `-0.12 ms` |
| `render-shared` | `496,674 B` / `161,939 B` | `3.75 ms` | `573,002 B` / `178,286 B` | `4.49 ms` | `+16,347 B` / `+0.74 ms` |
| **Total Frame-1 Worker JS** | **`3,259,487 B` / `1,000,009 B`** | **`27.89 ms`** | **`1,830,113 B` / `552,939 B`** | **`14.11 ms`** | **`-447,070 B` (`-44.7%`) / `-13.78 ms` (`-49.4%`)** |
| `stage2-hifi-passes` (async) | — | — | `743,986 B` / `219,105 B` | `5.40 ms` | Deferred past Frame 1 |
| `render-stage2-shared` (async) | — | — | `136,460 B` / `47,354 B` | `0.98 ms` | Deferred past Frame 1 |
| `stage2-world-passes` (async, desktop-only) | — | — | `534,782 B` / `176,393 B` | `4.78 ms` | Deferred past Frame 1; never fetched on mobile / `?q=low` |

- `apps/web/dev/worklet-dist.test.ts`: `worklets=34`, `jsAssets=816 <= 825`, `preloads=8`, `bootClosure=72 <= 80`.

## Checks

- `pnpm --filter @arcward/render exec vitest run src/frame/passes-lazy.test.ts`: `12/12` passed.
- `pnpm --filter @arcward/web exec vitest run dev/default-boot-barrel.test.ts dev/worklet-dist.test.ts`: `3/3` passed (`worklets=34`, `jsAssets=816 <= 825`, `bootClosure=72 <= 80`).
- Stage-1 `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run on PR #6422 head commit (receipt commented on PR #6422).
