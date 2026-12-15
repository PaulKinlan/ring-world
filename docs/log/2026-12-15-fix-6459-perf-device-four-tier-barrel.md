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
- `apps/web/src/flags/four-tier-quality.ts`: wrapped `import('../four-tier-quality/boot.ts')` in `mountLazyFlag(...)` with cancellation and error handling.
- `apps/web/dev/default-boot-barrel.ts` & `apps/web/dev/default-boot-barrel.test.ts`: removed `src/four-tier-quality/boot.ts` from `DEFAULT_BOOT_BARREL_MODULES` and pinned it in the excluded assertion list.
- `apps/web/dev/rolldown-chunks.ts` & `apps/web/vite.config.test.ts`: removed `'four-tier-quality'` from `DEFAULT_MAIN_BOOT_DIRS` so `four-tier-quality/boot.ts` emits a standalone `1.8 KB` chunk (`boot-*.js`) importing only `boot-shell` and `rolldown-runtime`, with regression checks verifying `four-tier-quality-*` never depends on `boot-features`, `boot-worldgen`, `layers`, or `_virtual_arcward-default-boot-barrel`.

## Verification

- Measured `apps/web/dist/assets`: `jsAssets = 827` (`<= 830`), bare `/` initial HTML + `8` preload scripts = `70,530 B` gzip (`<= 75,000 B` ratchet; `194,494 B` raw), `four-tier-quality-*.js` loads a `1.8 KB` standalone chunk (`boot-*.js`) importing only `boot-shell` and `rolldown-runtime` (zero `boot-features`, `boot-worldgen`, `layers`, or `_virtual_arcward-default-boot-barrel` dependency).
- Off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none`): passed in `43 s` (`repo checks` `4.7 s`, `4/4` affected tasks `37.7 s` including `@arcward/web:test:node` `464/464` files / `2,795/2,795` tests, `bundle-budget: passed`).
