# 2026-12-10 — Fauna, Weather & Stings Hardening (`packages/audio/src/{fauna,weather,stings}/**`)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-audio-fauna-weather-stings-hardening`
- **Scope (`9` files, `8 M` + `1 A`):**
  - `packages/audio/src/fauna/{worklet,player,fauna.test}.ts`
  - `packages/audio/src/weather/{worklet,start,weather.test}.ts`
  - `packages/audio/src/stings/{player,stings.test}.ts`
  - `docs/log/2026-12-10-feat-audio-fauna-weather-stings-hardening.md` (new)

## Real Bugs Fixed & Hardening

1. **Worklet safety (`fauna/worklet.ts`, `weather/worklet.ts`):**
   - Required strictly positive finite `sampleRate` (`> 0`, fallback `48_000`), ignored non-finite `'stats'` `id` messages, zeroed all output channels on `#stopped` before returning `false`, clamped stereo render length `n = right ? Math.min(left.length, right.length) : left.length` with unmatched tail zeroing, and zeroed trailing surround samples on length mismatch.
2. **Closed-context races, click-free teardown, `Object.hasOwn` opts, `MAX_PENDING_STATS = 32`, and unref'd timers (`fauna/player.ts`, `weather/start.ts`):**
   - Added `isContextClosed(ctx)` checks before/after `addModule` and after `new AudioWorkletNode`, `!ctx?.audioWorklet` check in `weather/start.ts`, `!Array.isArray(opts)` + `Object.hasOwn` on options, DOM-safe `(timer as unknown as { unref?: () => void }).unref?.()` on underrun poll timers, `MAX_PENDING_STATS = 32` cap on `weather/start.ts`, safe `playbackStats` & `output.connect` `try/catch`, and click-free silence ramp (`setTargetAtTime(0, t, 0.005)`) on teardown/stop.
3. **Stings player prototype & teardown safety (`stings/player.ts`):**
   - Enforced `!Array.isArray(...)` + `Object.hasOwn` on `createStingPlayer` options and `play` trigger options, safe `isContextClosed(ctx)` guard, `try/catch` around `src.onended = null`, and output gain silencing before disconnect on `dispose()`.

## Verification

- `./node_modules/.bin/biome check` (`8` touched TS files): **8 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/audio --project node src/fauna/ src/weather/ src/stings/`: **6/6 files, 33/33 PASS (`1.85 s`; `fauna 7.22 us/block`, `weather 0.0047 ms`, `stings 0.0048 ms`)**
