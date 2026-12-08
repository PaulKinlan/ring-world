# 2026-12-08 — Perf #277 (Part 2): `apps/web` boot `main.loaf` & remaining `ui.update` spikes

**Agent:** `[antigravity hydrogen-l-tf]` (`ui-craft`)
**Issue:** `Closes #277` (completing remaining `apps/web` boot `main.loaf` + remaining `ui.update` > `1.0 ms` p95 work after PR `#283` landed `@arcward/ui` layout/redraw fixes at `93ca46f`)
**Branch:** `antigravity/opt-277-web-loaf-and-ui`

## Root Causes Isolated via Chromium LoAF & Trace Profiling (`1920×1080`, `apple · metal-3`)

Profiling `runner.html?bench=great-noon-walk` and `orbital-sunset-pan` on `ee79020` with Chromium `LongAnimationFrame` attribution, `Tracing` (`devtools.timeline`, `blink.user_timing`, `v8.execute`, `blink`), and 50 µs CDP `Profiler` isolated three causes:

1. **`ui-onboarding-and-privacy` ignored `opts.dev` (`apps/web/src/flags/ui-onboarding-and-privacy.ts`):**
   - `bench/entry.ts` explicitly booted `startSkeleton({ ..., dev: false })`, but `ui-onboarding-and-privacy.ts` hard-coded `dev: import.meta.env.DEV` when calling `uiPkg.mountUi`.
   - Under Vite dev-server benchmark runs (`import.meta.env.DEV === true`), `perf-hud` opened on boot even with `dev: false`, running a per-frame `requestAnimationFrame` loop (`tick`), forcing `drawGraph` (`canvas.getContext('2d')` + `canvas.width/height` backing-store setup -> **`1.39 ms` `flush()`** on `great-noon-walk`; `1.90 ms` in PR `#302`), and rendering `✓`/`▲`/`✕` glyphs that triggered a **`31.35 ms` `InlineNode::ShapeTextIncludingFirstLine`** CoreText fallback layout stall.
2. **Synchronous module-boot `start-view` import graph (`apps/web/src/app.ts`):**
   - `apps/web/src/app.ts` statically imported `findStartPlace` from `./integration/start-view.ts`, pulling `@arcward/worldgen`, `@arcward/sim`, `@arcward/noise`, `@arcward/content` (`loadPlantSpecies`), and `@arcward/detmath` (`4` synchronous `WebAssembly.Module` + `WebAssembly.Instance` initializations) into synchronous `v8.evaluateModule` (`21.11 ms` on `great-noon-walk`, `17.88 ms` on `orbital-sunset-pan`).
   - Combined on the same animation frame with Chromium's initial `~34.2–34.7 ms` `BeginMainFrame`, synchronous module evaluation crossed the 50 ms LoAF threshold (`56.49 ms` LoAF in our baseline trace; `50.74–58.23 ms` across 3/4 scenes in PR `#302`).
3. **`start-view` slice duration (`apps/web/src/integration/start-view.ts`):**
   - `findStartPlace` ran `ringContext(spec)` before yielding and sliced `openStartSteps` at `SLICE_MS = 8` ms (`8.0–10.5 ms` main-thread microtask slices).

## Changes Made

- **`apps/web/src/app.ts`:**
  - Removed the top-level static `import { findStartPlace } from './integration/start-view.ts'` and replaced it with a dynamic `import('./integration/start-view.ts')` inside `startApp` only when `!app.address.sector && place.altM === undefined`.
  - Exposed `readonly dev: boolean` on `App` (`apps/web/src/app.ts` only; zero `packages/core` changes).
- **`apps/web/src/integration/start-view.ts`:**
  - Lowered `SLICE_MS` from `8` to `4` and extracted `maybeYield()` so `findStartPlace` can also yield right after `ringContext(spec)`.
- **`apps/web/src/flags/ui-onboarding-and-privacy.ts` & `.browser.test.ts`:**
  - Passed `dev: app.dev ?? import.meta.env.DEV` into `mountUi(...)` and added a regression test verifying `perf-hud` stays hidden under `dev: false` and shown under `dev: true`.
- **`packages/ui/src/panels/perf-hud/panel.ts`:**
  - Pre-initialized `ctx2d ??= canvas.getContext('2d')` in `start()` (`setVisible(true)`) and `ResizeObserver` (`warmCtx`) off the timed `flush()` path.

## Measured Before / After (`apple · metal-3`, headless Chrome for Testing, `1920×1080`, `high`)

| Scene / Check | Before (`ee79020` / `#302`) | After (`PR #304`) |
| --- | --- | --- |
| `great-noon-walk` (`15s`) `ui.update` p50 / p95 / max | `0.11` / `1.89` / `1.90 ms` | **`0.027` / `0.26` / `0.26 ms`** (**PASS** `<= 1.0 ms`) |
| `great-dusk-climb` (`10s`) `ui.update` p50 / p95 / max | `0.68 ms` p95 (`#302`) | **`0.027` / `0.27` / `0.27 ms`** (**PASS** `<= 1.0 ms`) |
| `orbital-sunset-pan` (`10s`) `ui.update` p50 / p95 / max | `0.11` / `0.76` / `0.76 ms` | **`0.027` / `0.25` / `0.25 ms`** (**PASS** `<= 1.0 ms`) |
| `small-ring-arch` (`10s`) `ui.update` p50 / p95 / max | `0.09` / `0.69` / `0.69 ms` | **`0.031` / `0.25` / `0.25 ms`** (**PASS** `<= 1.0 ms`) |
| `main.loaf` across all 4 M1 scenes | `50.74–58.23 ms` (3/4 scenes in `#302`; `56.49 ms` on baseline `great-noon-walk`) | **`0` events** (`undefined`, `loafs=0` on all 4 scenes) |
| `v8.evaluateModule entry.ts` | `21.11 ms` (`great-noon-walk`), `17.88 ms` (`orbital-sunset-pan`) | **`8.72–9.37 ms`** across all 4 scenes |
| Production `apps/web/dist` (`great` + Backquote HUD) | — | **`0` LoAF**, `v8.evaluateModule` `12.26 ms`, longest task `12.91 ms` |
| Backquote HUD toggled ON (`great-noon-walk`, 6s) | `ui.update` `1.365 ms`, `31.35 ms` `ShapeText` | **`ui.update` p50 `0.097` / p95 `0.402 ms`**, `ShapeText >= 1 ms: []` |

## Verification

- `pnpm check`: passed **6/6** Turbo tasks (`node tools/check/src/cli.ts`, `@arcward/ui` 16/16 files 66/66 tests + lint/typecheck, `@arcward/web` 4/4 files 24/24 tests across isolated + copy-fallback + lint/typecheck).
- `pnpm --filter @arcward/web build`: Vite production build cleanly split `dist/assets/start-view-*.js` (`15.28 kB`) out of `dist/assets/index-*.js`.
