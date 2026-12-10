# 2026-12-09 — Fix #2555: perf-profiler keyboard/forced-colors guards & habitat-acoustics zero-alloc AudioWorklet path

- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Closes:** `#2555` (follow-up for `#2507` and `#2516`)
- **Branch:** `antigravity/fix-2555-perf-profiler-habitat-acoustics`

## What changed

1. **`apps/web/src/perf-profiler/boot.ts` & `perf-profiler.test.ts` (`#2507` follow-up):**
   - Wired `shouldIgnorePerfProfilerHotkey` to check IME `ev.keyCode === 229`, pass full `(ev, doc)` into shared `isEditableKeyTarget(ev, doc)` (covering Shadow DOM `composedPath()` in `try/catch` and `doc.activeElement`), and reuse shared `isCleanViewActive(doc)` (covering both `html.aw-clean` and `.aw-ui.aw-clean`) alongside `hasOpenModalDialog(doc)` (`dialog[open]` and `[aria-modal="true"]:not([hidden])`).
   - Guarded capture-phase `Escape` in `onWinKeyDown` with shared `shouldHandlePanelEscape(ke, doc)` so `Escape` never steals from `defaultPrevented`, IME (`isComposing`/`keyCode === 229`), editable targets, open modals, or Clean View, calls `stopPropagation?.()`, and only returns focus to `pill` when `!isCleanViewActive(doc)` (matching `closeBtn`).
   - Expanded `@media (forced-colors: active)` rules with explicit `Canvas`/`CanvasText`, `ButtonFace`/`ButtonText` (`:hover`, `:focus-visible`), `Highlight`/`HighlightText` for `.aw-pp-pill[aria-expanded="true"]` (`:hover`, `:focus-visible`), `2px solid Highlight` focus ring, and `Highlight` pass bars.
   - Added unit test coverage for the full hotkey guard matrix, capture-phase `Escape` yield rules, Clean View focus suppression, and forced-colors rules.
2. **`packages/audio/src/habitat-acoustics/{engine.ts,worklet.ts,habitat-acoustics.test.ts}` (`#2516` follow-up):**
   - Replaced per-quantum array allocations in `biomeWeights()` with a module-level pre-allocated `BIOME_WEIGHTS` table and direct indexed lookups (removing array destructuring from `processBlock()` and `processCylinderTail()` hot paths).
   - Replaced the `new Float32Array(n)` fallback in `HabitatAcousticsProcessor.process()` for 1-channel hosts delivering `n > 128` frames with fixed 128-frame chunking over pre-allocated `#monoScratchL` and `#monoScratchR` scratch buffers (`0` heap allocations for any frame count).
   - Added a `worklet.ts` regression test asserting `0` `Float32Array` constructor allocations across 128-frame and 512-frame 1-channel `process()` calls with bit-exact `Math.fround` mono fold-down parity against `HabitatAcousticsEngine`.

## Verification

- `pnpm exec biome check apps/web/src/perf-profiler/ packages/audio/src/habitat-acoustics/` — `9/9` PASS
- `pnpm --filter @arcward/web exec tsc --noEmit` & `pnpm --filter @arcward/audio exec tsc --noEmit` — `0` errors
- `pnpm --filter @arcward/web exec vitest run --project node src/perf-profiler/perf-profiler.test.ts` — `3/3` PASS (`5ms`)
- `pnpm --filter @arcward/audio exec vitest run --project node src/habitat-acoustics/habitat-acoustics.test.ts` — `7/7` PASS (`0.0051 ms` per 128-frame quantum vs `0.35 ms` budget)
- `node tools/check/src/cli.ts` — `16/16` PASS
- `pnpm --filter @arcward/web build` — `1,863` modules built cleanly (`871ms`)
