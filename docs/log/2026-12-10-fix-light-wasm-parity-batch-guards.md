# 2026-12-10 — `@arcward/light` Frozen-Plate WASM/TS Parity, `Float64Array` Batch Guards & Pure-JS `B64_LUT` Fallback

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-light-wasm-parity-batch-guards`
- **Scope:** `packages/light/src/wasm/{runtime.ts,batch.ts,wasm.test.ts}`

## What changed

1. **Fix live WASM-vs-TS divergence on frozen/degenerate shadow-plate rings (`packages/light/src/wasm/runtime.ts`):**
   - When `plates.periodS <= 0` (or `dayS <= 0`), `squaresDayFractionAt` in TS returns `safeFract(safePhase / TWO_PI)` directly without subtracting `count * sNorm`, whereas `light-kernel.wat` always subtracted `count * sNorm` — causing WASM to report full daylight (`sunVisible = 1, skyLight = 1`) while TS/`workerd` reported total eclipse (`sunVisible = 0, skyLight = 0.0411`) at `sNorm = 0.37`.
   - Returning `null` from `squaresParams` when `dayS <= 0` routes both `evalSquaresLightWasmInto` and `lightAtBatchInto` cleanly to `squaresLightIntoTs` for 0-ULP bit-exact parity.
   - Wrapped `pOverR` in `safeRatio(safeNonNeg(plates.plateRadiusM), radiusM, 0)` so overflowing `plateRadiusM / radiusM` (`+Infinity`) maps to `0`, matching `plateEdgeAngle` (`squares.ts:84`).
   - Added `Math.abs(safeSNorm) >= 1e6` guards in `evalSquaresLightWasmInto` and `evalArtificialLightWasmInto` (matching `evalOrbitalLightWasmInto`).
2. **Pure-JS `B64_LUT` fallback in `decodeBase64` (`packages/light/src/wasm/runtime.ts`):**
   - Preserves `atob(b64)` when available and falls back to a zero-dependency `B64_LUT` decoder when `globalThis.atob` is absent so `light-kernel.wasm` compiles cleanly in minimal JS runtimes.
3. **Hardened `lightAtBatchInto` buffer checks & scheme-aware WASM fast path (`packages/light/src/wasm/batch.ts`):**
   - Enforced `instanceof Float64Array` on all 7 input/output buffers (throwing `RangeError` before aliasing/WASM execution instead of `TypeError`).
   - Gated `Math.abs(safeTimeS) <= 1e9` strictly on `light.kind === 'artificial'`, keeping Scheme A (`squares`) and Scheme B (`orbital`) on the WASM fast path even at large `|timeS| > 1e9`.
   - Skipped the `uArr` `> 1e100` scan and `uArr` overlap-copy on `light.kind === 'orbital'` (which does not read `uArr`).

## Verification & measurements

- `./node_modules/.bin/biome check packages/light/src/` — `25` files, `0` errors
- `./node_modules/.bin/tsc -p packages/light/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/light` — `8/8` files, `48/48 PASS` (`855 ms`; `[light-wasm] batch1024 squares: wasm=0.1477ms vs ts=0.5006ms (3.39x); track-sun batch: wasm=0.0881ms vs ts=0.6538ms (7.42x); track-sun scalar1024: wasm=0.3705ms vs ts=0.6918ms (1.87x)`)
