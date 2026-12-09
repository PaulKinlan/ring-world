# 2026-12-09 — Cinematic Photo & Ring-Day Timelapse Mode (`?flags=photo-mode`)

Agent: Antigravity (`render-taa`, `hydrogen-l-tf-high`)
Branch: `antigravity/feat-photo-mode-timelapse` (from `origin/main@c136b1e8`, Refs `#736`)

## Scope & Implementation

Implemented `?flags=photo-mode` strictly inside new `apps/web/src/photo-mode/*` and `apps/web/src/flags/photo-mode.ts` (`import.meta.glob` auto-discovered; OFF on bare `/`; zero edits to `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `packages/ui`, `packages/core`, `pnpm-lock.yaml`, or workflows):

- `apps/web/src/photo-mode/state.ts`:
  - Pure solar-fraction wrapping (`wrapDayFraction` via `floorMod`, normalizing `-0 -> +0`), timelapse speed clamping (`0..120x`, presets `[0, 1, 10, 30, 60, 120]`), `stepTimelapseFraction`, framing guide presets (`none`, `thirds`, `golden`, `cinema-239`), and `#5106`-compliant `shouldIgnorePhotoModeHotkey` (`Shift+P`) & `shouldIgnorePhotoModeEscape` (`Escape`), guarding IME `isComposing`, Shadow DOM `composedPath()[0]`, `<dialog open>`, and `[aria-modal="true"]:not([hidden])`.
- `apps/web/src/photo-mode/postcard.ts`:
  - Reuses `createWorkerFrameCapture` (`captureFrame`) and `composePostcardBlob` / `formatPostcardCaption` (`ctx.fillText`, PNG `tEXt` metadata, `0` `innerHTML`, `0` `<foreignObject>`, `0` external URLs) for safe local PNG download and optional clipboard link copy.
- `apps/web/src/photo-mode/ui.ts`:
  - Safe-DOM framing guide overlay (`thirds`, `golden`, `cinema-239`) and docked drawer (`role="region"`, ARIA labels, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `aria-live="polite"` status, `0` `innerHTML`, `0` `!important`).
- `apps/web/src/photo-mode/boot.ts` & `apps/web/src/flags/photo-mode.ts`:
  - Lazy-loaded `?flags=photo-mode` feature flag (`0` `configure()` overhead). Manages `.aw-clean` HUD hiding without clobbering pre-existing `.aw-clean`, `setTime` solar scrubbing, `setTimeScale` playback + restoration to `1` on exit/stop, malformed `sim.on('view')` / `onRingChange` guards, `obs.event` error isolation, and idempotent `stop()`.
- `apps/web/src/photo-mode/photo-mode.test.ts`:
  - Added Node unit tests (`0` raw `performance.now()`) covering math wrapping/clamping, `#5106` keyboard guards, canonical postcard captions, controller lifecycle/restoration, and flag auto-discovery.

## Verification

- `pnpm exec biome check` (`6` files): passed (`0` fixes/errors).
- `pnpm --filter @arcward/web typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`): passed.
- `pnpm --filter @arcward/web exec vitest run src/photo-mode --project node`: `1/1` file (`4/4` tests) passed.
- `pnpm --filter @arcward/web exec vitest run --project node`: `128/128` files (`635/635` tests) passed.
- `pnpm --filter @arcward/web build`: built cleanly in `904ms`.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`.
