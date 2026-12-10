# 2026-12-10 — Milestone `#120`: Flagship M2 Audio Trio Hardening (`packages/audio/src/{soundscape,ambience,footsteps}/**`)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-audio-flagship-trio-milestone-120`
- **Scope (`12` files, `11 M` + `1 A`):**
  - `packages/audio/src/soundscape/{dsp,worklet,start,start.test,worklet.test}.ts`
  - `packages/audio/src/ambience/{worklet,start,worklet.test}.ts`
  - `packages/audio/src/footsteps/{worklet,start,footsteps.test}.ts`
  - `docs/log/2026-12-10-feat-audio-flagship-trio-milestone-120.md` (new)

## Real Bugs Fixed & Hardening

1. **Surround/mismatched channel `RangeError` crash & post-`stop` dirty buffer zeroing (`soundscape/worklet.ts`, `ambience/worklet.ts`, `footsteps/worklet.ts`):**
   - Fixed unconditional `(out[c] as Float32Array).set(left)` crashes when surround channels are nullish or shorter than `left`, clamped stereo render length `n = right ? Math.min(left.length, right.length) : left.length` with unmatched tail zeroing, zeroed all output buffers on `#stopped` before returning `false`, validated finite positive `sampleRate` fallback (`48_000`), and ignored non-finite `'stats'` `id` payloads.
2. **Closed-context `addModule`/`AudioWorkletNode` races, click-free `stop()` ramp, `Object.hasOwn` opts, `MAX_PENDING_STATS = 32`, and unref'd underrun timers (`soundscape/start.ts`, `ambience/start.ts`, `footsteps/start.ts`):**
   - Checked `isContextClosed(ctx)` before/after `addModule` and after `new AudioWorkletNode`, checked `!ctx?.audioWorklet`, guarded `output.connect`, `playbackStats`, `obs.event`, and `obs.error` in `try/catch`, enforced `!Array.isArray(opts)` + `Object.hasOwn` on startup options, capped pending `'stats'` requests at `32` with clean rejection on eviction, called DOM-safe `(timer as unknown as { unref?: () => void }).unref?.()` on underrun poll intervals, and added click-free silence ramp (`setTargetAtTime(0, t, 0.005)`) on `stop()`.
3. **`TptSvf` NaN/Inf self-healing (`soundscape/dsp.ts`):**
   - Added zero-allocation finiteness self-healing in `TptSvf.stepBand` and `TptSvf.stepLow` so corrupted non-finite filter state resets cleanly to `0`.

## Verification

- `./node_modules/.bin/biome check` (`11` touched TS files): **11 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/audio --project node src/soundscape/ src/ambience/ src/footsteps/`: **14/14 files, 88/88 PASS (`1.36 s`; `soundscape 0.0192 ms`, `footsteps 0.0134 ms` / WASM `11.35x`, `soundscape-reverb-wasm 5.38x`)**
