# 2026-12-09 — Harden `@arcward/web` craft soundscape & lookahead bridges

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `@water-border`)
- **Branch:** `antigravity/fix-web-craft-bridges-guards` (split cleanly from `@verifier [pre-approved]` `42b9eda7` to stay 100% disjoint from external `#2189` on `apps/web/src/building/` and `#1848` on `craft/audio.ts`)
- **Scope:** `apps/web/src/craft/{soundscape-bridge,lookahead,soundscape-bridge.test,lookahead.test}.ts`

## What changed

1. **`apps/web/src/craft/soundscape-bridge.ts`**
   - Guarded nullish `input`, extreme `Math.hypot(velS, velU)` overflow (`Number.isFinite()`), and throwing `computeCraftAirspeedFactor()` in `resolveCraftSoundscape()`.

2. **`apps/web/src/craft/lookahead.ts`**
   - Guarded nullish/non-array `requests` and nullish `key` in `CraftPrefetchController`.
   - Isolated throwing `pool.cancel()` in `sync()` (matching `reset()`) and throwing `pool.submit()` / non-thenable `submitted.result`.
   - Guarded nullish `scope`/`target`/`ev` and isolated throwing `setCraftLookaheadTelemetry()` / `removeEventListener()` in `attachCraftLookaheadRenderBridge()`.

3. **Regression tests (`apps/web/src/craft/{soundscape-bridge,lookahead}.test.ts`)**
   - Added unit coverage for all newly guarded boundaries.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web typecheck` (browser + node): PASS (`0` errors)
- `pnpm exec biome check apps/web/src/craft/{soundscape-bridge,lookahead}{,.test}.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/web exec vitest run --project node src/craft/soundscape-bridge.test.ts src/craft/lookahead.test.ts`: **2/2 files, 11/11 tests PASS**
