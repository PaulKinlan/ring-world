# 2026-12-15 — fix(web/perf,boot): `perf.device` prototype-getter specs & `four-tier-quality` barrel isolation (`#6459`, Refs `#5374`)

- **Role:** `[antigravity wave41-builder]`
- **Issue:** `#6459` (`Refs #5374`)
- **Branch:** `antigravity/fix-6459-perf-device-four-tier-barrel`

## Root Causes

1. **`perf.device.cores: 0` in real browsers:**
   - `apps/web/src/perf-profiler/device.ts` (`ownProp` / `readNavigatorDeviceSpecs`) used `Object.hasOwn(nav, 'hardwareConcurrency')` and `Object.hasOwn(nav, 'deviceMemory')`.
   - On browser `Navigator` instances, `hardwareConcurrency` and `deviceMemory` are WebIDL getters on `Navigator.prototype` rather than own properties, so `readNavigatorDeviceSpecs(globalThis.navigator)` always returned `null` and `formatPerfDeviceEventFields()` emitted `cores: 0` (and omitted `memGb`).
2. **`four-tier-quality` `import.then` (`maxMs: 273 ms`) live LoAF spike:**
   - `apps/web/src/flags/four-tier-quality.ts` called `import('../four-tier-quality/boot.ts').then(...)` directly instead of `mountLazyFlag(...)`.
   - `apps/web/dev/default-boot-barrel.ts` included `src/four-tier-quality/boot.ts` in `DEFAULT_BOOT_BARREL_MODULES`, and `apps/web/dev/rolldown-chunks.ts` included `'four-tier-quality'` in `DEFAULT_MAIN_BOOT_DIRS`, causing `four-tier-quality` to pull `virtual:arcward-default-boot-barrel` / `boot-features` (~20 chunks including `boot-worldgen`, `layers`, `boot-ui`, `boot-audio`, `boot-sim`) and synchronously evaluate their module graphs on `import.then`, even though `four-tier-quality/boot.ts` only imports `boot-shell` modules (`@arcward/obs`, `quality.ts`).

## Changes

- `apps/web/src/perf-profiler/device.ts`: added `readNavSpecNumber(nav, key)` with `try/catch` guarded property access for `'hardwareConcurrency'` and `'deviceMemory'` so `Navigator.prototype` WebIDL getters read accurately.
- `apps/web/src/perf-profiler/perf-profiler.test.ts`: added `Object.create(proto)` prototype-getter and throwing-getter unit tests for `readNavigatorDeviceSpecs`.
- `apps/web/src/flags/four-tier-quality.ts`: scheduled `attachFourTierQuality` via `mountLazyFlag(() => Promise.resolve({ attachFourTierQuality }), ...)` with cancellation and error handling, avoiding a separate dynamic chunk (`jsAssets <= 830`) while yielding cleanly off the apply loop.
- `apps/web/dev/default-boot-barrel.ts` & `apps/web/dev/default-boot-barrel.test.ts`: removed `src/four-tier-quality/boot.ts` from `DEFAULT_BOOT_BARREL_MODULES` and pinned it in the excluded assertion list.
- `apps/web/dev/rolldown-chunks.ts` & `apps/web/vite.config.test.ts`: removed `'four-tier-quality'` from `DEFAULT_MAIN_BOOT_DIRS` and excluded `four-tier-quality/boot.ts` from `MAIN_LAZY_SHARED_GROUP` so `four-tier-quality-*.js` emits a self-contained `2.3 KB` chunk importing only `boot-shell` and `rolldown-runtime`, with regression checks verifying `four-tier-quality-*` never depends on `boot-features`, `boot-worldgen`, `layers`, `lazy-shared`, or `_virtual_arcward-default-boot-barrel`.

## Verification

- Measured `apps/web/dist/assets`: `worklets = 35`, `jsAssets = 830` (`<= 830`), `preloads = 8`, `bootClosure = 71`, `four-tier-quality-*.js` is a `2.3 KB` standalone chunk importing only `boot-shell` and `rolldown-runtime` (`0` dependencies on `boot-features`, `boot-worldgen`, `layers`, `lazy-shared`, or `_virtual_arcward-default-boot-barrel`).
- Stage 2 strict check (`pnpm check --strict`) recorded on the PR.
