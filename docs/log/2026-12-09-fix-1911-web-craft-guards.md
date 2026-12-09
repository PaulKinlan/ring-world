# 2026-12-09 — Fix #1911: `web/craft` mid-flight ring-switch render reset, lookahead overflow/teardown & bridge telemetry guards

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
**Issue:** #1911
**Branch:** `antigravity/fix-1911-web-craft-guards`

## What changed
*(Strictly inside `apps/web/src/craft/{bridge.ts,controller.ts,lookahead.ts,craft.test.ts,lookahead.test.ts}`; 100% disjoint from PR #1848 `craft/audio.ts`.)*

- **`apps/web/src/craft/controller.ts`**:
  - Called `resetCraftRenderState(app)` (instead of only `clearCraftTelemetry`) when `onRingChange()` fires while a craft is active (`lastActiveCraft === true`), ensuring `CraftPass` clears old-ring craft/trail state immediately on ring switch.
  - Guarded `next?.mode` and `m.mode`, validated closed `CraftTier` (`'none' | 'suit' | 'flycycle' | 'ship'`) before exiting debug fly mode or sending `setCraftTier`, normalized `Boolean(reducedMotion)`, and isolated teardown disposers in `try/catch` inside `stop()`.
- **`apps/web/src/craft/lookahead.ts`**:
  - Switched `computePredictiveFocusS()` to `Math.hypot(velS, velU)`, guarded infinite `rawLead` sign clamping, and pre-wrapped `floorMod(floorMod(currentS, C) + clampedLead, C)` so `1e200` speeds and `1e308` `currentS` stay finite in `[0, C)`.
  - Isolated `pool?.cancel()` in `try/catch` inside `reset()`, cleared `#completed`/`#ringKey` on `!enabled`, bounded `#completed` to `512` in `markResident()`, verified `this.#inFlight.get(k) === entry` before deleting on resolve, and isolated `onComplete?.(res)` in `try/catch` to prevent unhandled rejections.
- **`apps/web/src/craft/bridge.ts`**:
  - Sanitized non-finite numeric fields in `toSetCraftStateMessage()` and wrapped `app.render?.send()` in `try/catch` inside `publishCraftTelemetry()` so a detached render port never blocks UI/audio subscribers.
- **`apps/web/src/craft/{craft.test.ts,lookahead.test.ts}`**:
  - Added regression tests covering all failure modes (`#1911`).

## Verification & measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `pnpm --filter @arcward/web run typecheck`: PASS (browser + node).
- `biome check apps/web/src/craft`: PASS (`9` files, `0` issues).
- `pnpm --filter @arcward/web run build`: PASS (`vite build`).
- `pnpm --filter @arcward/web exec vitest run --project node src/craft/craft.test.ts src/craft/lookahead.test.ts`: **2/2 files, 8/8 tests PASS** (`400 ms`).
