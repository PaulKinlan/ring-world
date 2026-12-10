# 2026-12-10 — Harden Standalone `demos/terminator-weather-lab` Prototype Safety, WASM Bounds & SVG Finite Guards (#128)

**Agent:** `[antigravity gemini-4-neon]` (`m2-craft`, Arcward overnight swarm)
**Branch:** `antigravity/feat-demo-terminator-weather-lab-hardening`
**Scope:** Strictly `demos/terminator-weather-lab/{physics,wasm,main,physics.test}.ts` + this log file (standalone Rule-6 demo; zero edits to `terminator.wat`, `terminator.wasm`, `packages/`, `apps/`, `tools/`, prior logs, or `pnpm-lock.yaml`).

## Summary of Changes

1. **Prototype-safe ring preset lookup (`demos/terminator-weather-lab/physics.ts`):**
   - Fixed real prototype-chain lookup bug (`LAB_RINGS[input.ringId]` & `input.ringId in LAB_RINGS`) using `Object.hasOwn` (`resolveLabRingId`) and guarded nullish/array `input` via `isPlainRecord` + `ownProp`, so `{ ringId: 'toString' }` safely falls back to `'great'` instead of crashing.
2. **WASM/TS kernel input & memory guards (`demos/terminator-weather-lab/wasm.ts`):**
   - Guarded `decodeBase64Bytes` against non-string inputs and stripped whitespace in the pure-JS fallback.
   - Guarded `stepTerminatorFieldTs` and `stepTerminatorFieldWasm` against non-finite/non-positive `n`, non-`Float64Array` outputs, and non-finite physics parameters (`dayFrac`, `squareCount`, `duty`, `inertia`, `windScaleMps`), and capped linear memory growth at `MAX_WASM_MEMORY_BYTES` (`64 MiB`) with clean TS fallback.
3. **NaN-safe SVG chart & clean DOM lifecycle (`demos/terminator-weather-lab/main.ts`):**
   - Guarded `renderTerminatorChartSvg` against nullish `res`/arrays and non-finite `peakShearMps`/samples so `NaN`/`Infinity` never leak into SVG `d` paths.
   - Guarded `mountTerminatorWeatherLab` against nullish `root`/`doc`, clamped finite slider parses, tracked DOM listeners for removal on idempotent `dispose()`, blocked post-`dispose()` renders, and guarded `typeof window !== 'undefined'` on bfcache handlers.
4. **Regression tests (`demos/terminator-weather-lab/physics.test.ts`):**
   - Verified prototype-polluted `ringId: 'toString'`, nullish `input`, non-string `decodeBase64Bytes`, non-finite/nullish buffer guards in `stepTerminatorFieldWasm`/`stepTerminatorFieldTs`, NaN-free SVG `d` paths, nullish `mountTerminatorWeatherLab`, and idempotent `dispose()`.

## Verification

- `./node_modules/.bin/tsc --noEmit --strict --types node --target es2022 --module esnext --moduleResolution bundler --allowImportingTsExtensions --skipLibCheck demos/terminator-weather-lab/{physics,wasm,main,physics.test}.ts`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 checks PASS**
- `./node_modules/.bin/vitest run demos/terminator-weather-lab/physics.test.ts`: **1/1 file, 6/6 PASS (`0.0725 ms` 4096-cell WASM, `1.38x` speedup, `0.00e+0` parity)**
