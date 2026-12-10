# 2026-12-10 — Web Habitat Telemetry, First Light & Living Explore Hardening (`PR #122`)

- **Tool / Model:** Antigravity (`antigravity gemini-4-neon`, swarm worker `markings-ui`)
- **Branch:** `antigravity/feat-web-telemetry-onboarding-living-hardening`
- **Scope (`10` files, `9 M` + `1 A`):**
  - `apps/web/src/habitat-telemetry/{model,boot,habitat-telemetry.test}.ts`
  - `apps/web/src/first-light/{sequence,boot,first-light.test}.ts`
  - `apps/web/src/living-explore/{habitat,boot,living-explore.test}.ts`
  - `docs/log/2026-12-10-feat-web-telemetry-onboarding-living-hardening.md`

## Changes
1. **`apps/web/src/habitat-telemetry/` (`model.ts`, `boot.ts`, `habitat-telemetry.test.ts`):**
   - Upgraded `wrapHabitatAbsS` to exact modular `mulModFinite` so `ts0 = 1e305` with huge `circumferenceM = 1e307` stays finite without overflow, normalizes `-0 -> 0`, and guards `!Array.isArray(pos)`.
   - Added `!Array.isArray(spec)` guards across `isCylinderSpec`, `resolveGeneratorId`, `classifyAtmosphereState`, and `cylinderBandPairs`.
   - Upgraded `HABITAT_TELEMETRY_CSS` from `100vw` to `100dvw` across desktop and `@media (max-width: 600px)`, and added hidden-tab skip (`isDocHidden`) to the `setInterval` sampler.
2. **`apps/web/src/first-light/` (`sequence.ts`, `boot.ts`, `first-light.test.ts`):**
   - Upgraded `wrapFirstLightAbsS` to exact modular `mulModFinite` with nullish/array `pos` guards and `-0 -> 0`.
   - Added `!Array.isArray` guards across `isFinitePos`, `resolveFirstLightOptionBPairs`, and `isFirstLightPosInOptionBWindow`.
   - Upgraded `FIRST_LIGHT_CSS` from `100vw` to `100dvw`, replaced direct `opts.*` reads in `attachFirstLight` with `safeOpts` (fixing `attachFirstLight(app, null)` throws with `0` raw `opts.` leaks), added finite clamps on `leadS` & `completeHideMs`, and applied DOM-safe `.unref?.()` on `hideTimer`.
3. **`apps/web/src/living-explore/` (`habitat.ts`, `boot.ts`, `living-explore.test.ts`):**
   - Fixed real case-sensitivity bug in `classifyLivingExploreHabitat`: normalized `generatorId` with `.toLowerCase()` before `Object.hasOwn(LIVING_EXPLORE_GENERATOR_PROFILES, ...)` so `'  REDWOOD-CALDERAS-V1  '` resolves to its curated profile instead of falling back to uncurated defaults.
   - Added `!Array.isArray(spec)` guards in `resolveLivingExploreOptionBPairs` and `classifyLivingExploreHabitat`.
   - Upgraded `EXPLORE_MODES_CSS` from `100vw`/`100vh` to `100dvw`/`100dvh`, added `!Array.isArray(opts)` guard in `attachLivingExploreDrawer`, and hardened `copyShareUrl` origin validation via `parseSafeOrigin` (`http:`/`https:` only, rejecting C0/DEL/C1 control characters and `javascript:` origins).

## Verification
- `./node_modules/.bin/biome check apps/web/src/habitat-telemetry apps/web/src/first-light apps/web/src/living-explore`: `13 files, 0 issues`
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0 errors`
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `./node_modules/.bin/vitest run --root apps/web --project node src/habitat-telemetry/ src/first-light/ src/living-explore/ src/skeleton/bundle-diet.test.ts`: `4/4 files, 25/25 PASS` (`advanceView = 0.11 us/view`, budget `100 us`)
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/habitat-telemetry/habitat-telemetry.browser.test.ts src/first-light/first-light.browser.test.ts src/living-explore/living-explore.browser.test.ts`: `3/3 files, 5/5 PASS`
- `./node_modules/.bin/vite build apps/web`: `PASS (2,186 modules)`
