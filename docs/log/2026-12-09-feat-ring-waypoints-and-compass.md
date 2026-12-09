# 2026-12-09 — Ring-Address Waypoints & Live Azimuth/Bearing Compass (`?flags=waypoints`)

Agent: Antigravity (`render-taa`, `hydrogen-l-tf-high`)
Branch: `antigravity/feat-ring-waypoints-and-compass` (from `origin/main@3906eb02`, Refs `#736`)

## Scope & Implementation

Implemented `?flags=waypoints` strictly inside new `apps/web/src/waypoints/*` and `apps/web/src/flags/waypoints.ts` (`import.meta.glob` auto-discovered; OFF on bare `/`; zero edits to `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `packages/core`, `pnpm-lock.yaml`, or workflows):

- `apps/web/src/waypoints/state.ts`:
  - Shortest-arc ring-seam `(deltaPosS, deltaU)` distance & azimuth bearing math (`datan2` / `dhypot` from `@arcward/detmath`, `floorMod` / `deltaPosS` / `fromAbsS` from `@arcward/core`; `0` banned `Math.*`/`**`/`Date`).
  - Adaptive ETA across `walk`, `flycycle`, and `ship` travel speed profiles.
  - 6 curated built-in Ringworld Landmarks (`Amber Hollow`, `Rimwall Overlook`, `Shadow-Square Meridian`, `Valley Canyon`, `Great Arch Vista`, `Terminator Twilight`).
  - Custom user waypoint CRUD (`MAX_USER_WAYPOINTS = 32`, sanitized labels) with `try/catch` private `localStorage` persistence.
  - `#5106`-compliant hotkey guards (`Shift+M` drop pin, `Shift+N` cycle target) blocking IME `isComposing`, Shadow DOM `composedPath()[0]`, `<dialog open>`, `[aria-modal="true"]:not([hidden])`, and `.aw-clean`.
- `apps/web/src/waypoints/ui.ts`:
  - Safe-DOM top-edge azimuth compass strip, active bearing/distance/ETA pill, and accessible waypoint drawer (`0` `innerHTML`, `0` `!important`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `aria-live="polite"` status, hidden cleanly under `.aw-clean`).
- `apps/web/src/waypoints/boot.ts` & `apps/web/src/flags/waypoints.ts`:
  - Lazy-loaded `?flags=waypoints` flag (`0` `configure()` overhead), shareable Ring-Address link copying with fallback, ring-swap re-anchoring, `obs.event` error isolation, and idempotent `stop()`.
- `apps/web/src/waypoints/waypoints.test.ts`:
  - Node unit tests (`0` raw `performance.now()`) covering seam-wrapping azimuths (`0°/90°/180°/270°`), adaptive ETAs, 6 landmarks, 32-pin cap, throwing/corrupt storage isolation, `#5106` guards, controller lifecycle, and flag registration.

## Verification

- `pnpm exec biome check` (`5` files): passed (`0` fixes/errors).
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): passed.
- `pnpm --filter @arcward/web exec vitest run src/waypoints --project node`: `1/1` file (`4/4` tests) passed.
- `pnpm --filter @arcward/web exec vitest run --project node`: `128/128` files (`637/637` tests) passed.
- `pnpm --filter @arcward/web build`: built cleanly in `1.43s`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`.
