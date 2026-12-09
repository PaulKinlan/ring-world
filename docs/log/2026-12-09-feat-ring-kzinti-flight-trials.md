# Log: Ringworld Flycycle & Ship Time-Trial Course Manager (`?flags=flight-trials`, `Alt+Shift+T`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, worker `render-taa`)
- **Date:** 2026-12-09
- **Refs:** `#736, #1844`
- **Branch:** `antigravity/feat-ring-kzinti-flight-trials`

## What Was Built

Added lazy-loaded `?flags=flight-trials` strictly inside new isolated files (`apps/web/src/flight-trials/*` and `apps/web/src/flags/flight-trials.ts`, zero edits to existing files, `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):

1. **`apps/web/src/flight-trials/courses.ts`**
   - 4 curated deterministic Ringworld flight courses (*Spill-Mountain Rim Run*, *Arch-Shadow Canyon Slalom*, *Kzinti Sky-Glider Thermal Climb*, *Supersonic Chord Sprint*), using `@arcward/core` `deltaPosS`/`fromAbsS` and `@arcward/detmath` (`datan2`, `dhypot`, `floorMod`) with zero banned `Math.*`/`Date`/`**` and `NaN`/`-0` safety.
2. **`apps/web/src/flight-trials/timer.ts`**
   - Pure split-timer state machine (`createTrialRunState`, `advanceTrialTimer`, `awardMedalForTime`), `Object.hasOwn` JSON schema sanitization, `-0 -> +0` normalization, and `loadTrialRecords`/`saveTrialRecords` evaluating `globalThis.localStorage` strictly inside `try/catch`.
3. **`apps/web/src/flight-trials/ui.ts`**
   - Safe-DOM drawer, launcher chip, and `createElementNS` SVG course elevation profile (`renderElevationProfileSvg`), `0` `innerHTML`, `0` `.aw-ui[hidden]`, `0` `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, discrete `role="status"` `aria-live="polite"`, `:focus-visible`, `prefers-reduced-motion`, `forced-colors` (`Highlight` focus outline), `root` `keydown` `stopPropagation()` passing `Escape`, plain `KeyH`, and `Alt+Shift+T` through cleanly, and complete DOM/`<style>`/listener cleanup on `dispose()`.
4. **`apps/web/src/flight-trials/boot.ts` & `apps/web/src/flags/flight-trials.ts`**
   - Collision-free `Alt+Shift+T` hotkey guard (`shouldIgnoreFlightTrialHotkey`: `isComposing`/`keyCode === 229`, Shadow DOM `composedPath()[0]`, `html.aw-clean`, `.aw-ui.aw-clean`, `dialog[open]`, `[aria-modal="true"]:not([hidden])`, and `querySelector` throw fall-through), `rAF` gate-tracking loop while `open || run.active`, `?benchShot=1` bypass, `onRingChange` re-resolution, `obs.event`/`obs.error` isolation, post-`stop()` safety, `0` `configure()` overhead, OFF on bare `/`.
5. **`apps/web/src/flight-trials/flight-trials.test.ts`**
   - 5 tests (`0` raw `performance.now()`) covering all 4 courses, seam-wrapping telemetry, throwing `localStorage` getter & `__proto__` JSON defense, `#5106` Clean View/modal/`querySelector`-throw/IME/Shadow DOM/`Space` isolation + `Escape`/`KeyH` passthrough, Gold split-timer finish, SVG elevation profile, post-`stop()` safety, `?benchShot=1`, and flag auto-discovery.

## Verification & Newly-Merged Blocker Discovery

- `pnpm exec biome check --write apps/web/src/flight-trials/ apps/web/src/flags/flight-trials.ts`: PASS (`Checked 6 files`, `0` warnings/errors).
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `pnpm --filter @arcward/web exec vitest run src/flight-trials --project node`: PASS (`1/1` file, `5/5` tests, `995ms`).
- `pnpm --filter @arcward/web exec vitest run --project node`: `130/131` files (`665/666` tests) passed; `1` failure in newly-merged `src/flag-hub/catalog.test.ts:179` (`missing WEB_FLAG_HUB_ENTRIES for flight-trials`), which asserts every flag in `allFlags()` is listed manually in `apps/web/src/flag-hub/presets.ts` (blocking all parallel new opt-in flag PRs until `flag-hub` auto-populates from `allFlags()` or relaxes that assertion).
- `pnpm --filter @arcward/web build`: PASS (`839ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
