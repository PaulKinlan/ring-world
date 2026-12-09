# 2026-12-09 — Fix `#2010`: Harden `apps/web/src/ecology/boot.ts`

- **Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `@waterfalls`)
- **Issue:** `#2010`
- **Branch:** `antigravity/fix-2010-web-ecology-guards`

## What changed

1. **`apps/web/src/ecology/boot.ts`**
   - Sanitized `opts.intervalMs`, `opts.colsPerPoll`, `opts.maxCells`, and `opts.warmupSteps` against `NaN`/`±Infinity` (`colsPerPoll: NaN` previously stalled `grid.inStep` forever; `intervalMs: Infinity` caused a 1 ms `setInterval` spin).
   - Clamped `applyLocalDamage(damageQ16)` to `[0, ECOLOGY_Q_MAX]` (preventing negative values like `-5000` from wrapping `Uint16Array` to `60536` / ~92% damage, or `> ECOLOGY_Q_MAX` wrapping back near `0`).
   - Wrapped `ringContext(spec)`/`generateTreeOfLife(spec)`/`createEcologyGrid(...)` inside `initGridFor()` in `try/catch` so degenerate specs degrade cleanly instead of crashing `attachEcologyHud()`/`onRingChange()` and leaking timers/DOM.
   - Hardened `posToNorm()` against non-finite/non-positive `circumferenceM`/`widthM` and extreme `pos.ts0` overflow, clamped `cellCol`/`cellRow >= 0`, optional-chained `app.readLiveView?.()`, guarded nullish `e`/`doc` and `.aw-ui[hidden]` in `shouldIgnoreEcologyHotkey()`, guarded `!next` in `onRingChange()`, and isolated all `stop()` teardown steps in `try/catch`.
2. **`apps/web/src/ecology/boot.test.ts`**
   - Added deterministic regression tests covering `NaN`/`Infinity` options, negative and `> ECOLOGY_Q_MAX` `applyLocalDamage()` clamping, degenerate `RingSpec` + throwing `unsubRing` teardown, and nullish/hidden-UI hotkey guards.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `@arcward/web` `typecheck` (browser + node), `biome check src/ecology/`, and `vite build`: PASS
- `@arcward/web` Node Vitest (`src/ecology/boot.test.ts`): PASS
- `@arcward/web` Chromium Vitest (`src/ecology/boot.browser.test.ts`): PASS
