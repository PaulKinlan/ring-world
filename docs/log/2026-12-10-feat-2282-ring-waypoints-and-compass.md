# 2026-12-10 — `#2282` `?flags=waypoints` Azimuth Compass Strip, Curated Landmarks & `Shift+M` Pins (`Closes #2282`)

**Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
**Branch:** `antigravity/feat-2282-ring-waypoints-and-compass`
**Issue:** `#2282` (`Closes #2282`)

## Summary

Implemented opt-in `?flags=waypoints` (`apps/web/src/flags/waypoints.ts` + `apps/web/src/waypoints/{model,storage,ui,boot,waypoints.test}.ts` + regenerated `README.md` flag row via `pnpm --filter @arcward/web flags:doc`):
- **Top-edge azimuth compass strip (`aw-waypoints-root`):** live heading readout (`HDG 000°`), +-70° FOV compass markers (`◆` curated landmarks, `★` personal pins, locked target highlight), and quick actions (`Pin (Shift+M)`, `Waypoints (Alt+Shift+,)`).
- **6 Curated Ring Landmarks (`CURATED_RING_LANDMARKS`):** deterministic coordinates projected onto any active `RingSpec`, using `@arcward/core` `deltaPosS` / `fromAbsS` / `normalisePos` and `@arcward/detmath` (`datan2`, `dhypot`, `floorMod`, `clamp`) with overflow-safe `ts0 = 1e305` / `-0` guards.
- **Cap-32 Personal Pins (`Shift+M`):** persisted per ring in `localStorage` under `try/catch` (`MAX_CUSTOM_WAYPOINTS = 32`, FIFO eviction, control-char sanitization, prototype-pollution-safe JSON parsing).
- **Adaptive ETA & Shareable Ring-Address URLs:** mode-aware speed estimation (`walk`, `fly`, `flycycle`, `ship`) + canonical `formatAddress(addressFromView(...))` URLs with clipboard / `execCommand('copy')` support.
- **`#5106` & `#8544` Compliance:** `0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`, Clean View (`body:has(.aw-ui.aw-clean)`), `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)` (`ButtonFace`/`ButtonText`/`Highlight` `:focus-visible`), IME `229`/editable/modal guards, capture-phase `Escape`, refcounted `<style>` + `stop()` teardown, `0` bytes on bare `/`.

## Off-GPU Verification

- `pnpm --filter @arcward/web exec biome check --write` & `pnpm --filter @arcward/web lint` (`882` files): **PASS** (`0` warnings/fixes)
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit` app + node): **PASS** (`0` errors)
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 25 src/waypoints/waypoints.test.ts`: **PASS** (`1/1` file, `4/4` tests x25 repeats in `244 ms`)
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/flags-doc.test.ts`: **PASS** (`1/1` file, `4/4` tests in `1.20 s`)
- `node --experimental-strip-types tools/check/src/cli.ts`: **all `17` repo checks PASS**
- `pnpm --filter @arcward/web build`: **PASS** (`2214` modules transformed, built in `1.27 s`)
- Final `pnpm check` after `#4627` `main-red` lands: pending `[gpu-lock]` turn.
