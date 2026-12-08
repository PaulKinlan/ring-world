# 2026-12-08: Live hot-swap ring-class controller, `App.updateRing`, and `?flags=instant-class-switch` (`#179` PR 2/2)

Author: `[antigravity hydrogen-l-tf-xhigh]`
Issue: `#179` (`Closes #179` — PR 2/2 in `@arcward/web`)
Spec: `docs/tasks/instant-class-switch.md`
Branch: `antigravity/feat-179-web-instant-switch`

## Summary

Completed **PR 2/2** (`@arcward/web`) building on merged `PR #762` (`@arcward/ui`, `252a134`), enabling live in-place switching across ring classes (`1`–`5` or `ring-picker` `"Keep view"`) without reloading the page:

- **`apps/web/src/instant-class-switch/transform.ts` & `transform.test.ts`:**
  - `projectRingSpawn(oldSpec, newSpec, pos)`: preserves fractional longitudinal arc `floorMod(absS(pos), oldSpec.circumferenceM) / oldSpec.circumferenceM * newSpec.circumferenceM` normalized via `fromAbsS`, and clamps cross-ring `u` inside `[-newSpec.widthM * 0.48, +newSpec.widthM * 0.48]`.
  - `computeHotSwapTransform(...)`: preserves `newGroundH + Math.max(0, pos.h - oldGroundH)` as `altM` in `'fly'` mode, omits `altM` in `'walk'` mode so `sim` snaps to dry walkable terrain, keeps exact `[yaw, pitch]`, and maps `timeS = timeForT(newSpec, spawn, tAt(oldSpec, pos, lastTimeS))` to hold `dayFraction` constant across differing ring day lengths.
  - `buildHotSwapAddress(...)` & `appendKeptQueryExtras` / `formatHotSwapUrl`: updates `?class=` without resetting ring name or unrelated overrides and preserves `?flags=`, `?q=`, `?telemetry=`, `?tour=1`, and hash.
- **`apps/web/src/instant-class-switch/swap.ts` & `bridge.ts`:**
  - Serializes consecutive swaps cleanly (`1 -> 5 -> 3`) and lazily dynamic-imports `groundFor, ringContext` from `@arcward/worldgen` only on first `'fly'` swap (matching `@arcward/sim`'s `defaultGroundForRing` without forcing static `@arcward/sim` barrel retention or pulling `@arcward/worldgen` into the initial `wire` boot chunk).
  - `bridge.ts` exposes zero-cost `WeakMap<App, PresetSwitchHandler>` registration (`registerInstantClassSwitch` / `instantClassSwitchUiApi`) so `?flags=instant-class-switch` adds zero bundle weight when off.
- **`apps/web/src/app.ts` & `app.test.ts`:**
  - Added optional additive `readCurrentView()`, `updateRing(next)`, and `onRingChange(listener)` on `App`, keeping `sim.on('view')` reading live `app.spec` (never stale closure `spec`), clearing pending throttled URL writes before calling `history.replaceState` + `hub.setContext`, preserving `?tour=1` alongside `?q=`/`?telemetry=` in `link()`, broadcasting `setRing` (`render` + `sim`) and `setTime` (`sim`), and logging `obs.event('ring.hot_swap', { from, to, keepView, mode })`.
- **`apps/web/src/flags/instant-class-switch.ts` & `apps/web/src/flags/ui-onboarding-and-privacy.ts`:**
  - Registered `?flags=instant-class-switch` (`allFlags()` unique) lazy-loading `swap.ts`.
  - Wired `ui-onboarding-and-privacy.ts` to read dynamic `app.spec ?? spec` in `setTimeOfDay` & `sim.on('view')`, pass `...instantClassSwitchUiApi(app)` to `mountUi`, suppress speed spikes across hot-swaps, and push `ui.update({ ring, address, dayFraction })` on `app.onRingChange`.
- **`apps/web/src/flags/instant-class-switch.browser.test.ts`:**
  - Added browser integration tests (both `FakeWorker` and real `defaultWorkers` WebGPU render + sim + worldgen pools) verifying consecutive `1 -> 5 -> 3` live swaps (`app.spec`, `replaceState` URL, `<select>` value, `look` pitch, `fly` mode, and `0` console/page/obs errors).

## Verification

- `pnpm --filter @arcward/web test` (Mac GPU lock `#2065`, released `#2068`):
  - Node + Chromium isolated: **50 passed (50)** files, **296 passed (296)** tests (`29.57 s`, incl. `transform.test.ts` `6/6`, `swap.test.ts` `4/4`, `app.test.ts` `4/4`, `instant-class-switch.browser.test.ts` `2/2` in `3305 ms`).
  - Chromium non-isolated copy fallback: **16 passed (16)** files, **86 passed (86)** tests (`17.44 s`, incl. `instant-class-switch.browser.test.ts` `2/2` in `3663 ms`).
- Off-GPU checks & production build:
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
  - `pnpm lint` (`biome check .`): PASS (`0` errors)
  - `pnpm exec turbo run typecheck --affected`: PASS
  - `pnpm --filter @arcward/web build`: PASS (`wire-*.js` `75.62 kB` / `28.08 kB` gzip; `swap-*.js` `1.83 kB` lazy chunk; `@arcward/worldgen` stays lazy).
