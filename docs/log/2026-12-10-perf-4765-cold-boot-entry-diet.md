# 2026-12-10 — Cold-Boot Static Entry Bundle Diet (`Refs #4765` Slice #3)

- **Tool / Model:** Antigravity (`auto` / `render-taa`)
- **Branch:** `antigravity/perf-4765-cold-boot-entry-diet`
- **Issue:** `Refs #4765` (Slice #3: cold-boot `<modulepreload>` static entry diet + `bundle-diet.test.ts` tightening)

## What I Did

Split heavy static value imports out of eagerly-globbed `apps/web/src/flags/*.ts` modules so they no longer land in the cold-boot static HTML `<modulepreload>` entry graph:

1. **`apps/web/src/living-explore/configure.ts` + `compose.ts` + `flags/living-explore.ts`**:
   - Extracted the lightweight pre-boot flag planner (`applyLivingExploreConfigure`, `resolveLivingExplorePlan`, flag lists) into `living-explore/configure.ts` and re-exported from `compose.ts`, keeping the ~1,260-line Explore Modes drawer catalog off cold boot.
2. **`apps/web/src/ui/onboarding-boot.ts` + `flags/ui-onboarding-and-privacy.ts` + `flags/clean-view-coverage.test.ts`**:
   - Moved `apply(app)` mount wiring (`@arcward/ui`, `@arcward/light`, `@arcward/ringspec`, `perf-profiler/{model,toggle,device}`, `hud/*`, `integration/*`, `craft/bridge`, `instant-class-switch/bridge`, `share/api`, `world.ts`) behind a lazy `import('../ui/onboarding-boot.ts')`, keeping `configure()` and pure helper exports (`buildNavigationUrl`, `fourTierQualityUiBridge`, `UI_*_SPEED_*`) lean in `flags/ui-onboarding-and-privacy.ts`. Added `'ui/onboarding-boot.ts'` to `ARCWARD_UI_MOUNT_MODULES` in `flags/clean-view-coverage.test.ts`.
3. **`apps/web/src/flags/perf-profiler.ts`**:
   - Replaced static `import { setPerfProfilerSource } from '../perf-profiler/toggle.ts'` with lazy `import('../perf-profiler/toggle.ts')` inside `apply(app)` with clean abort/teardown.
4. **`apps/web/src/flags/audio-soundscape.ts` + `audio-soundscape.test.ts`**:
   - Inlined `SOUNDSCAPE_FLAG_ACTIVE_ATTR` / `SOUNDSCAPE_FLAG_STATE_EVENT` (dropping static `../audio/a11y-bridge.ts`) and changed `../audio/soundscape-params.ts` re-export to `export type` only (dropping `soundscape-params.ts` + `audio/world-probe.ts` from cold boot; updated `audio-soundscape.test.ts` to import `computeSoundscapeSnapshotParams` directly from `../audio/soundscape-params.ts`).
5. **`apps/web/src/flags/underground-caves.ts` + `underground-caves.test.ts`**:
   - Changed `../underground-caves/acoustics.ts` re-export to `export type` only (dropping `15.8 kB` of cave acoustics from cold boot; updated `underground-caves.test.ts` to import runtime helpers directly from `../underground-caves/acoustics.ts`).
6. **`apps/web/src/flags/shared-world-sync.ts` & `flags/class-atmosphere.ts`**:
   - Inlined `SHARED_WORLD_SYNC_FLAG = 'shared-world-sync'` (dropping `11.7 kB` of `shared-world/types.ts`) and `CLASS_ATMOSPHERE_FLAG = 'class-atmosphere'` (dropping static `@arcward/ringspec` from `flags/`).
7. **`apps/web/src/mobile/quality/{configure,apply-tier,tier}.ts` + `flags/mobile-quality-tier.ts`**:
   - Split synchronous `configureTier` (`configure.ts`) from runtime resolution governor (`apply-tier.ts` -> `governor.ts`) and lazy-loaded `apply-tier.ts` inside `flags/mobile-quality-tier.ts`'s `apply(app)`.
8. **`apps/web/src/perf-offer/{configure,offer}.ts` + `flags/lighter-graphics-offer.ts`**:
   - Split synchronous `configureOffer` (`configure.ts`, reading `memory.ts` only) from runtime `applyOffer` (`offer.ts`, importing `refreshFromIntervals` from `../mobile/quality/configure.ts` instead of `tier.ts`), and lazy-loaded `offer.ts` inside `flags/lighter-graphics-offer.ts`'s `apply(app)`.
9. **`apps/web/src/skeleton/bundle-diet.test.ts`**:
   - Extended `findStaticValueImports` to catch `export { ... } from '...'` value re-exports as well as `import`, added `@arcward/light`, `@arcward/content`, `@arcward/detmath`, `@arcward/ringspec` to `FORBIDDEN_EAGER_PACKAGES`, added `FORBIDDEN_EAGER_FLAG_REL_IMPORTS` locking all 16 heavy relative modules out of `src/flags/*.ts`, and added constant-parity assertions for every inlined constant.

## Measured Cold-Boot Bundle Impact (`pnpm --filter @arcward/web build`)

Static HTML `<script>` + `<link rel="modulepreload">` cold-boot entry graph:

| Metric | Before (`1fa129bba`) | After (`perf-4765-cold-boot-entry-diet`) | Delta |
| --- | --- | --- | --- |
| Total cold-boot static JS (raw) | `491.11 kB` (9 chunks) | `412.06 kB` (10 chunks) | **`-79.05 kB` (`-16.1%`)** |
| Total cold-boot static JS (gzip) | `159.17 kB` | `134.42 kB` | **`-24.75 kB` (`-15.6%`)** |

## Verification

- `pnpm --filter @arcward/web run lint` (`976` files) & `typecheck`: PASS
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`19/19` repo checks incl. `hud-z-ladder`, `ip-hygiene`, `test-hygiene` Gate 3)
- Targeted Node tests (`bundle-diet`, `clean-view-coverage`, `audio-soundscape`, `underground-caves`, `ui-onboarding-and-privacy`, `living-explore`, `ringworld-flight`, `perf-profiler`, `perf-offer/card`): PASS
- `pnpm check --browser=none --no-shared-browser`: PASS in `11 s` (`4/4` Turbo tasks, `0 cached`; `@arcward/web:test:node` **`272/272` files / `1,543/1,543` tests**, `@arcward/web:build` `1.53 s`)
- Full uncached `[chromium-slot]` `pnpm check`: **`pnpm check passed on cb8f38df3 in 48 s`** (`19/19` repo checks in `2.5 s`; `@arcward/web` `lint`, `typecheck`, `build`, `test:node` **`272/272` files / `1,543/1,543` tests** in `7.4 s`; `@arcward/web:test:browser` uncached in `36.7 s`: `chromium-isolated` **`96/96` files / `257/257` tests**, `vitest.copy.config.ts` **`22/23` files / `72/74` tests** with pre-existing `skeleton-shared.browser.test.ts` skip).
