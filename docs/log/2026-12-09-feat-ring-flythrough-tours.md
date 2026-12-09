# Log: Curated Ringworld Sightseeing Flythrough Tours (`?flags=flythrough-tours`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`, worker `render-taa`)
- **Date:** 2026-12-09
- **Refs:** `#736`
- **Branch:** `antigravity/feat-ring-flythrough-tours`

## What Was Built

Added lazy-loaded `?flags=flythrough-tours` curated autopilot sightseeing tours strictly inside new `apps/web/src/flythrough-tours/*` and `apps/web/src/flags/flythrough-tours.ts` (zero edits to existing files, `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`):

1. **`apps/web/src/flythrough-tours/tours.ts`**
   - 5 curated deterministic sightseeing flight paths (*Amber Hollow Dawn Glide*, *Great Arch Spire Run*, *Rimwall Canyon Skim*, *Terminator Twilight Crossing*, *Shadow-Square Eclipse Watch*) with 5 sorted keyframes each and curated `dayFraction` lighting targets.
   - Smooth cubic Hermite interpolation (`cubicHermite`) over `(sM, uM, hM)` using ring-seam `deltaPosS` / `fromAbsS` / `absS` wrapping and shortest-arc yaw interpolation (`wrapSignedAngleRad`), with zero banned `Math.*`/`**`/`Date`.
   - `#5106` `Shift+Z` hotkey guards (`shouldIgnoreFlythroughHotkey`): rejects modifiers (`ctrl`/`meta`/`alt`), `repeat`, `defaultPrevented`, `isComposing`, editable controls (including Shadow DOM `composedPath()[0]`), `<dialog open>`, `[aria-modal="true"]:not([hidden])`, `.aw-ui.aw-clean`, and `.aw-clean`.
2. **`apps/web/src/flythrough-tours/ui.ts`**
   - Safe-DOM drawer + `aria-live="polite"` chapter caption bar (`createElement`/`textContent` only; zero `innerHTML`, zero `!important`, zero `.aw-ui[hidden]`).
   - Includes `body:has(.aw-ui.aw-clean) .aw-flythrough-root` hiding, `:focus-visible` outlines, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, and a `keydown` `stopPropagation()` boundary on `.aw-flythrough-root` so focused controls (e.g., Space/WASD) do not bubble into game movement while keeping `Shift+Z` working.
3. **`apps/web/src/flythrough-tours/boot.ts`**
   - Lazy autopilot runtime (`attachFlythroughTours`) supporting `play()`, `pause()`, `togglePlay()`, `selectTour()`, `scrub()`, `setSpeed()`, `setOpen()`, `Shift+Z` drawer toggling, `rAF` playback with delta clamp (`0.1s`), `?benchShot=1` bypass, `visibilitychange` auto-pause when `document.hidden`, `onRingChange` re-sampling, `obs.event` isolation, and idempotent `stop()`.
4. **`apps/web/src/flags/flythrough-tours.ts`**
   - Auto-discovered via `import.meta.glob` (`flythrough-tours`), OFF by default (`SKELETON_DEFAULT_FLAGS` unchanged), zero `configure()` startup overhead, dynamic `import('../flythrough-tours/boot.ts')` inside `apply()`, early-stop safe, `obs.error` isolation.
5. **`apps/web/src/flythrough-tours/tours.test.ts`**
   - 7 tests covering all 5 curated paths, seam-wrapping & shortest-arc interpolation, `#5106` `Shift+Z` guards, `attachFlythroughTours` play/pause/scrub/speed/`Shift+Z`/`Space` isolation/visibility pause/ring-swap/`?benchShot=1`/`stop()`, and flag auto-discovery (`0` raw `performance.now()`).

## Verification

- `pnpm exec biome check --write apps/web/src/flythrough-tours/ apps/web/src/flags/flythrough-tours.ts`: PASS (`Checked 5 files`, `0` warnings/errors).
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`).
- `pnpm --filter @arcward/web exec vitest run src/flythrough-tours --project node`: PASS (`1` file, `7/7` tests, `830ms`).
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`129/129` files, `651/651` tests, `7.90s`).
- `pnpm --filter @arcward/web build`: PASS (`vite build`, `810ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
- Verified `KeyZ` hotkey isolation: `apps/web/src/transit/boot.ts` explicitly ignores `e.shiftKey`, so `Shift+Z` (`flythrough-tours`) has `0` collisions across `apps/web/src/` and `packages/ui/src/`.
