# Outpost VHF Relay Receiver & SVG Spectrum Meter (`?flags=outpost-radio`, `Refs #2330`)

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-2330-outpost-radio`
- **Base `origin/main`:** `f9f2e5d32` (merged latest `origin/main` incl. `#4647`)

## 1. Summary

- **`apps/web/src/outpost-radio/model.ts`**:
  - Deterministic `118.0–136.0 MHz` station generator (`buildOutpostStations`) seeding 12 unique-channel Ring relays (`Builder Relay`, `Rimwall Weather Buoy`, `Canyon Beacon`, `Arch Survey Transponder`) per `RingSpec`.
  - Float64 seam-safe proximity & bearing math via `@arcward/core` (`deltaPosS`, `normalisePos`, `fromAbsS`) and `@arcward/detmath` (`clamp`, `dhypot`, `dsin`, `dcos`, `floorMod`), guarding `ts0 = 1e308`, `s = 0` seam wrap, `NaN`/`Infinity`, degenerate `RingSpec`, and `-0 -> +0` normalization.
  - Real-time `36`-bin VHF spectrum computation (`evaluateOutpostRadio`), `-110..-32 dBm` signal estimation, lock tolerance (`±0.25 MHz`), and bidirectional `stepScanFrequency` wrap-around.
- **`apps/web/src/outpost-radio/ui.ts`**:
  - Pure DOM + `createElementNS` `36`-bar SVG spectrum meter + cursor line (`0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`).
  - All 5 Clean View selectors, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, discrete `role="status"` `aria-live="polite"`, refcounted `<style id="aw-outpost-radio-style">`, and idempotent `destroy()`.
- **`apps/web/src/outpost-radio/boot.ts` & `apps/web/src/flags/outpost-radio.ts`**:
  - Opt-in lazy `FeatureFlag` (`?flags=outpost-radio`, zero bytes on bare `/`).
  - Collision-free `Alt+Shift+R` (`shouldIgnoreOutpostRadioHotkey`) + widget-scoped `Escape` collapse guarding `defaultPrevented`, `repeat`, IME `229`, `composedPath()`/`activeElement` editables, `dialog[open]`/`[aria-modal="true"]`, and Clean View.
  - Mute-safe optional WebAudio carrier monitor created strictly on explicit `Monitor` user click, synchronized with `AUDIO_MUTE_CHANGE_EVENT` / `AUDIO_A11Y_CHANGE_EVENT`, and closed cleanly on partial-init error or `stop()`, alongside `visibilitychange` rAF pause/resume and `onRingChange`.
- **`README.md`**: Regenerated via `pnpm --filter @arcward/web flags:doc` (`240 flags, 26 on by default`, adding `outpost-radio`). Will re-run during `[gpu-lock]` pass after upstream merges if needed.

## 2. Verification (Off-GPU)

- `pnpm exec biome check` (`898` files in `@arcward/web`): PASS (`0` fixes).
- `pnpm --filter @arcward/web run typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 10 src/outpost-radio/outpost-radio.test.ts`: `1/1` (`4/4` x `10` repeats) PASS in `653ms`.
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bundle-diet.test.ts src/skeleton/flags-doc.test.ts`: `2/2` (`7/7`) PASS.
- `pnpm --filter @arcward/web run test:node`: `249 passed (249)` files, `1442 passed (1442)` tests PASS.
- `node --experimental-strip-types tools/check/src/cli.ts`: all 17 repo checks PASS.
- `pnpm --filter @arcward/web run build`: Vite production build PASS (`1.77s`).
- `[gpu-lock]` full `pnpm check` queued.
