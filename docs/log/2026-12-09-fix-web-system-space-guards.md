# 2026-12-09 — Harden `apps/web/src/system-space/{boot,audio,render-bridge,store}.ts`

**Agent:** antigravity previous model (`@water-border`)  
**Branch:** `antigravity/fix-web-system-space-guards`

## Summary of changes

1. **`apps/web/src/system-space/boot.ts`**
   - Fixed `shouldIgnoreSystemSpaceHotkey()` stub-document bug (`doc.querySelector?.('.aw-ui.aw-clean') !== null` evaluated `undefined !== null` to `true` when `querySelector` was absent -> switched to `!= null` inside `try/catch`), guarded nullish `e`/`doc`, and honored `.aw-ui[hidden]`.
   - Fixed `computeStarPosInto()` overflow for extreme `clockTimeS` (`floorMod(safeTimeS, rotS)` and `floorMod(safeTimeS, periodS)` before multiplying by `TWO_PI`) and added component-wise modulo fallback for extreme finite `pos.ts0` (`1e308`).
   - Sanitized `opts.pollMs` (`0` disables the interval cleanly instead of spinning at `0 ms`; positive finite values clamp into `[16, 60_000]`; invalid values default to `100 ms`).
   - Added `safeNowMs()` in `startLoop()`, guarded nullish `next` in `offRingChange()`, isolated `ringKey()`, `rimPortsForRing()`, `nearestRimPortInto()`, `opts.onRenderSnapshot()`, `doc.dispatchEvent()`, and every `stop()` teardown step.
2. **`apps/web/src/system-space/audio.ts`**
   - Wrapped `factory()` in `try/catch` in `ensureController()` so transient audio init failures recover cleanly.
   - Guarded nullish `input` in `sync()` and nullish `nextSpec` in `onRingSwap()`, sanitized non-finite `dockPan`/`pan`/`intensity`, and isolated `dispatchDocEvent()`, `ctrl.*` calls, and every `stop()` teardown step.
3. **`apps/web/src/system-space/render-bridge.ts`**
   - Deduplicated `bindPort(port)` (`if (activePort === port) return;`) to prevent duplicate `'message'` listeners on re-bind, isolated port teardown/start, guarded nullish `baseHooks`/`passes`, and guarded throwing `ringKey()` in `onRing()`/`onPasses()`.
4. **`apps/web/src/system-space/store.ts`**
   - Rejected array entries in `sanitizeEntry()`, guarded non-string `systemId` in `find()`, and guarded malformed/blank `spec`/`spec.star` in `registerRing()`.
5. **Tests**
   - Added regression tests in `apps/web/src/system-space/boot.test.ts` and `apps/web/src/system-space/audio.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit` browser + node)
- `pnpm --filter @arcward/web exec biome check src/system-space`: PASS (`6` files, `0` issues)
- `pnpm --filter @arcward/web exec vitest run --project node src/system-space/boot.test.ts src/system-space/audio.test.ts`: **2/2 files, 8/8 tests PASS** (`791 ms`, `sampleNow=1.85us` vs `100us` budget)
- `pnpm --filter @arcward/web build`: PASS (`vite build`, `1.86 s`)
