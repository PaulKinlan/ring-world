# 2026-12-09 — Fix `#1695` (`packages/audio/src/ambience/` mono `right === null` water downmix, early idle/vacuum silence check, and `start.ts` pending coalescing & `stats()` hardening)

**Tool / model:** `antigravity gemini-4-neon` (`scale-specs`)
**Issue:** `#1695`
**Branch:** `antigravity/fix-1695-audio-ambience-dsp`

## What changed

1. **`packages/audio/src/ambience/voice.ts`**
   - Preserved constant-power water loudness when `right === null` (`Math.sqrt(waGL * waGL + waGR * waGR) * Math.SQRT1_2 * waterEnv`) so hard-right water (`waterPan = +1`) is not silently dropped on mono outputs.
   - Hoisted the `!active` fast exact-silence check above gust/lap `Math.sin()` and all 4 `StereoSvf.set()` (`Math.tan()`) calls so silent/vacuum blocks skip all trig and filter setup.

2. **`packages/audio/src/ambience/start.ts`**
   - Coalesced pending `{ type: 'params' }` and `{ type: 'windOverride' }` entries in-place during `audioWorklet.addModule()` startup (preserving `'stats'`).
   - Guarded `node.port.postMessage()` inside `send()` so detached ports do not throw from `setParams`/`setWindOverride`, and ensured `stats()` deletes its `waiting` map entry and rejects cleanly on failure.
   - Wrapped the `output.gain.value = safe` fallback inside `try/catch` in `setVolume()`.

3. **`packages/audio/src/ambience/voice.test.ts`**
   - Added deterministic unit tests covering `right === null` hard-right water downmix, pending `params`/`windOverride` coalescing preserving `stats`, `setVolume()` fallback, and detached-port `stats()` rejection.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio typecheck`: **PASS**
- `pnpm --filter @arcward/audio exec biome check .`: **PASS** (`114` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run --project node src/ambience/`: **PASS** (`3/3` files, `16/16` tests; 128-frame stereo `0.00534 ms/quantum` vs `0.15 ms` budget)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/ambience/start.browser.test.ts`: **PASS** (`1/1` file, `5/5` tests, `2.77 s`)
