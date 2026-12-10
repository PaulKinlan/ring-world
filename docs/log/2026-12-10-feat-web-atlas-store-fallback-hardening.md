# 2026-12-10 — PR #147: Core `@arcward/web` Atlas Store & Non-WebGPU Preview Fallback Hardening

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-web-atlas-store-fallback-hardening`
- **Owned Scope:**
  - `apps/web/src/atlas-store/validate.ts`
  - `apps/web/src/atlas-store/store.ts`
  - `apps/web/src/atlas-store/boot.ts`
  - `apps/web/src/atlas-store/store.test.ts`
  - `apps/web/src/fallback/acoustic.ts`
  - `apps/web/src/fallback/horizon.ts`
  - `apps/web/src/fallback/canvas.ts`
  - `apps/web/src/fallback/boot.ts`
  - `apps/web/src/fallback/fallback.test.ts`

## Summary of Fixes & Hardening

1. **`apps/web/src/atlas-store/{validate,store,boot}.ts`**:
   - `validate.ts`: expanded `hasControlChar` to reject C1 controls (`0x80..0x9f`), guarded `opts` against nullish/array inputs (`safeOpts`), and added `Object.hasOwn` checks across `entries`, `waypoints`, and `visitedSectors` loops to reject sparse-array prototype holes.
   - `store.ts`: added `safeOpts` guard (zero raw `opts.` leaks), `dbName` control-char/length validation, `MAX_SAVE_DEBOUNCE_MS` (`3,600,000 ms`) cap preventing 32-bit `setTimeout` overflow, `idb.open` shape validation, and settled-once `tx.onerror` handlers alongside `req.onerror`/`tx.onabort` in `load()` and `rings()`.
   - `boot.ts`: added `safeOpts` guards in `bindAtlasChannel` and `attachAtlasStore` (zero raw `opts.` leaks), isolated `link.onAtlas(...)` in `try/catch`, and validated `initialSnapshots instanceof Map`.
2. **`apps/web/src/fallback/{acoustic,horizon,canvas,boot}.ts`**:
   - `acoustic.ts`: guarded nullish/array `spec`/`opts`, deduplicated concurrent `start()` calls with a generation guard so `stop()`/`dispose()` during `await ctx.resume()` aborts cleanly without leaking live oscillators/noise nodes, tracked and disconnected `droneGain` on teardown (fixing leaked GainNode), wrapped `createContext()` in `try/catch`, clamped `sampleRate` to `[8_000, 192_000]`, and eliminated IEEE-754 `-0`/drift in `setDayFraction`.
   - `horizon.ts`: exported overflow-safe `wrapPreviewAbsS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`) and modular `safePreviewDeltaS`; guarded nullish/array `spec`/`opts` and `NaN` `archSamples`/`horizonSamples` (which previously collapsed `arch` and `horizon` to empty arrays!).
   - `canvas.ts`: guarded non-object/array `data`, clamped RGB/alpha channels against non-finite values, clamped tiny-canvas sun radial gradient radii (`glowR >= 2.5`, `innerR <= glowR * 0.5`), and validated array shapes for `arch`/`horizon`/`landmarks`.
   - `boot.ts`: upgraded leaked `<style>` injection to per-document `WeakMap<Document, number>` ref-counting with `releaseStyle(doc)` on `stop()`; exported `PREVIEW_FALLBACK_CSS` with `box-sizing: border-box`, mobile `100dvw` clamp, and `@media (forced-colors: active)` state-specificity + `Highlight` `:focus-visible` compliance (zero `!important`); hardened `Escape` handling against `defaultPrevented`/repeat/IME/editable targets/open modals; added `safeOpts` (zero raw `opts.` leaks) and `try/catch` isolation around audio, clipboard, DOM, and `app.onRingChange` hooks.

## Verification

- `./node_modules/.bin/biome check` on all 9 touched files: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/atlas-store/store.test.ts`, `src/fallback/fallback.test.ts`, `src/skeleton/bundle-diet.test.ts`): **3/3 files, 14/14 PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules)**
