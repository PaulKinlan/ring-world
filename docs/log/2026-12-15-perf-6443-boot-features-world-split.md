# 2026-12-15 · Split `dropOnLowStart` world modules out of `boot-features`, `boot-worldgen`, and `default-boot-barrel` (`#6443`, `Refs #5374`)

## What changed

- **`apps/web/dev/rolldown-chunks.ts` & `apps/web/vite.config.ts`**:
  - Extracted the Rolldown chunk configuration into `apps/web/dev/rolldown-chunks.ts` (keeping `apps/web/vite.config.ts` at 232 LOC, below the 600-LOC ceiling) and re-exported its public API from `apps/web/vite.config.ts`.
  - Split `DEFAULT_MAIN_BOOT_DIRS` (10 core directories: `atlas-store`, `audio-director`, `contextual-hud`, `crash-replay`, `first-lap`, `first-light`, `flag-hub`, `four-tier-quality`, `tool-dock`, `vista-hunts`) from `DEFAULT_WORLD_BOOT_DIRS` (11 desktop-only `dropOnLowStart` directories: `a11y-settings`, `caves-lighting`, `echo-stones`, `ecology`, `fauna`, `models`, `season-look`, `underground-caves`, `weather`, `weather-coupled`, `world-screens`).
  - Added `MAIN_WORLD_BOOT_FEATURES_GROUP` (`world-features`, priority 29) for `DEFAULT_WORLD_BOOT_DIRS` and the 4 matching UI panels (`a11y-settings`, `caves-hud`, `echo-stones`, `fauna-guide`), while keeping `echo-stones/{ancient-seed,ring-guards}.ts` inside `boot-features` so core `first-light` never statically pulls `world-features`.
  - Added `MAIN_WORLD_BOOT_WORLDGEN_GROUP` (`world-worldgen`, priority 14) for `dropOnLowStart` `@arcward/worldgen` subsystems (`caves`, `ecology`, `fauna`, `life/tree-of-life`, `lore`, `weather`, and heavy `volume/{column-cache,field,ground,index,ray-intervals,raycast,store}.ts`), while keeping `volume/{foundation,profiles,types}.ts`, `volume/wasm/*`, and `generators/dispatch.ts` in `boot-worldgen` (`priority: 12`) so `boot-worldgen` has zero static imports into `world-worldgen`.
- **`apps/web/dev/default-boot-barrel.ts`**:
  - Split the single `virtual:arcward-default-boot-barrel` into `virtual:arcward-default-boot-barrel` (`DEFAULT_BOOT_BARREL_MODULES`, 25 core bare `/` lazy targets) and `virtual:arcward-world-boot-barrel` (`WORLD_BOOT_BARREL_MODULES`, 17 `dropOnLowStart` targets) via `rewriteBootBarrelImports`, so mobile / `?q=low` flag activation never fetches `world-features` or `world-worldgen`.
- **Tests**:
  - Updated `apps/web/dev/default-boot-barrel.test.ts`, `apps/web/vite.config.test.ts` (including built `dist/assets` static-closure assertions guaranteeing `boot-features`, `boot-worldgen`, `boot-sim`, and `_virtual_arcward-default-boot-barrel` never statically import `world-features`, `world-worldgen`, or `_virtual_arcward-world-boot-barrel`), and `apps/web/dev/worklet-dist.test.ts` (`jsAssets` ceiling `825 -> 830` for `_virtual_arcward-world-boot-barrel`; actual emitted count is `826`, `bootClosure=71`).

## Measurements (`pnpm --filter @arcward/web build`)

Measured on `apps/web/dist/assets` using `zlib.gzipSync(..., { level: 9 })` and 21-run median `node --experimental-vm-modules` `vm.SourceTextModule` parse latency (3 warmup iterations).

### Baseline (`origin/main@64be2baae`) vs Split (`origin/main@d3d610bba` + patch)

| Chunk | Baseline Raw | Baseline gz9 | Baseline Parse | Split Raw | Split gz9 | Split Parse | Delta gz9 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `boot-features` | 782,808 B | 226,938 B | 8.10 ms | 464,404 B | 132,415 B | 3.96 ms | **-94,523 B (-41.7%)** |
| `boot-worldgen` | 433,284 B | 164,387 B | 5.08 ms | 224,659 B | 86,983 B | 2.27 ms | **-77,404 B (-47.1%)** |
| `layers` (boot path) | 206,888 B | 83,313 B | 2.27 ms | 206,884 B | 83,315 B | 2.00 ms | +2 B |
| **Core total (`boot-features` + `boot-worldgen` + `layers`)** | **1,422,980 B** | **474,638 B** | **15.45 ms** | **895,947 B** | **302,713 B** | **8.23 ms** | **-171,925 B (-36.2%)** |

### Emitted core vs desktop-only (`dropOnLowStart`) split chunks

| Chunk | Role | Raw | gz9 | Parse (median) |
| --- | --- | ---: | ---: | ---: |
| `boot-sim-Cce0Q_B8.js` | Core boot sim helpers | 43,664 B | 15,810 B | 0.41 ms |
| `_virtual_arcward-default-boot-barrel-z-jOt7aC.js` | Core bare `/` lazy barrel (25 modules) | 127,611 B | 45,173 B | 0.94 ms |
| `world-features-CND1eVhI.js` | Desktop-only `dropOnLowStart` features | 320,918 B | 96,705 B | 2.74 ms |
| `world-worldgen-G7HwZCiU.js` | Desktop-only `dropOnLowStart` worldgen | 209,459 B | 79,115 B | 1.90 ms |
| `_virtual_arcward-world-boot-barrel-D_Nhyavg.js` | Desktop-only lazy barrel (17 modules) | 129,884 B | 48,065 B | 1.27 ms |
| **Desktop-only total deferred from mobile / `?q=low`** | `world-features` + `world-worldgen` + `world-boot-barrel` | **660,261 B** | **223,885 B** | **5.91 ms** |

- `worklet-dist.test.ts`: `worklets=34`, `jsAssets=826` (`<= 830`), `preloads=8`, `bootClosure=71` (`<= 80`, down from `74`).
- `index.html` + cold preload closure: `70,444 B` gz9 (within `75,000 B` budget).

## Checks run

- `pnpm --filter @arcward/web build` -> PASS
- `pnpm --filter @arcward/web exec vitest run dev/default-boot-barrel.test.ts vite.config.test.ts dev/worklet-dist.test.ts src/skeleton/initial-preload.test.ts src/skeleton/bundle-diet.test.ts` -> PASS (`5` test files, `26/26` tests)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` -> pending run after committing log.
