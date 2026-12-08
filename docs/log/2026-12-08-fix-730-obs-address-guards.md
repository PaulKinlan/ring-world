# Fix #730: Guard obs.gauge/count/hist/hub and formatAddress against non-finite values

- **Date:** 2026-12-08
- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `waterfalls`
- **Issue:** #730 (`bug(obs,address): guard obs.gauge/count/hist/hub against non-finite inputs and prevent NaN URLs in formatAddress`)
- **Branch:** `antigravity/fix-730-obs-address-guards`

## What changed

Strictly inside `packages/obs/src/**` and `packages/address/src/**`:

1. **`packages/obs/src/recorder.ts`**
   - Guarded `obs.count(name, v)` and `obs.gauge(name, v)` with `Number.isFinite(v)` so `NaN`/`±Infinity` cannot poison summed counters, overwrite valid gauges, or serialise `"v":null` on the wire.
   - Guarded `initObs({ sampleEvery })` with `Number.isFinite` fallback to `60`.
   - Guarded `obs.end(token)` with `Number.isInteger(token)` so `NaN`/fractional tokens cannot touch slot `0`.
2. **`packages/obs/src/hist.ts`**
   - Guarded `Hist.add(ms)` with `!Number.isFinite(ms) || ms < 0` so `NaN`, `±Infinity`, and negative samples cannot corrupt `count`, bucket `0`, or `max`.
   - Guarded `Hist.percentile(q)` against non-finite `q` and clamped `q` into `[0, 1]`.
3. **`packages/obs/src/hub.ts`**
   - Sanitised `opts.flushMs` (`> 0` and `<= 2_147_483_647`, else `10_000`) to prevent 32-bit `setInterval` 1 ms busy-spin.
   - Made `hub.stop()` idempotent so repeated calls do not re-run `flush(true)` or `s.close?.()`.
4. **`packages/address/src/address.ts`**
   - Guarded every numeric field in `formatAddress` (`x`, `y`, `t`, `look`, `alt`, `radiusM`, `widthM`, `dayLengthS`, `gravityG`, `oceanFraction`) so non-finite or out-of-range inputs are omitted (and finite pitch clamped to `[-90, 90]`) instead of emitting `NaN`/`Infinity` URLs.
5. **Regression tests**
   - Added unit tests in `packages/obs/src/{recorder,hist,hub}.test.ts` and `packages/address/src/address.edge.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/obs`: `typecheck` PASS, `lint` PASS (`31` files, `0` issues), Node tests **9/9** files / **66/66** tests PASS (`238 ms`, `obs.span: 6.41 ns/call`)
- `@arcward/address`: `typecheck` PASS, `lint` PASS (`14` files, `0` issues), tests **5/5** files / **85/85** tests PASS (`606 ms`)
