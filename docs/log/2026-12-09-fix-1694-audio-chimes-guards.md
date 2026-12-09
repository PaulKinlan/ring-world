# 2026-12-09 — `fix(audio/chimes)` (#1694)

- **Tool / Model:** Antigravity (`gemini-4-neon`, `@water-border`)
- **Issue:** #1694
- **Branch:** `antigravity/fix-1694-audio-chimes-guards`
- **Owned files:** `packages/audio/src/chimes/{voice.ts,start.ts,chimes.test.ts}`, `docs/log/2026-12-09-fix-1694-audio-chimes-guards.md`

## What changed

1. **Mono `right === null` panning collapse (`packages/audio/src/chimes/voice.ts`):**
   - Computed `const hasRight = right !== null; const mono = t.mono || !hasRight;` before `#configurePanning(t.pan, mono)` in `ChimeVoice.render()` so hard-right wind chimes (`pan = +1`, `mono = false`) are equal-power centered onto `left` instead of silently dropped when rendering to mono buffers.
2. **Coalesced pending `params`, detached-port `stats()` rejection & `setVolume` fallback (`packages/audio/src/chimes/start.ts`):**
   - Coalesced pending `{ type: 'params' }` messages in-place (`pendingParamsIndex`) during `addModule()` startup (preventing unbounded queue growth while preserving `{ type: 'stats' }` requests).
   - Guarded `workletNode.port.postMessage` during pending queue flush, rejecting and removing any failed `{ type: 'stats' }` entry from `waiting`.
   - Made `send()` return `boolean` so `stats()` immediately deletes its `waiting` entry and rejects when `node.port.postMessage` throws on a detached port.
   - Added fallback `output.gain.value = safe` when `output.gain.setTargetAtTime` throws in `setVolume()`.
3. **Regression tests (`packages/audio/src/chimes/chimes.test.ts`):**
   - Verified hard-right chimes render bit-identically to mono on `right === null`, pending `params` coalesce into 1 latest message while preserving queued `stats()`, `setVolume` falls back to `gain.value` on throw, and detached-port `stats()` rejects immediately.

## Checks & measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/audio exec biome check .`: PASS (`114` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run --project node src/chimes/`: **1/1 file, 12/12 tests PASS** (`10.32 us/quantum` vs `150 us` real budget)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/chimes/start.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`1.12 s`)
