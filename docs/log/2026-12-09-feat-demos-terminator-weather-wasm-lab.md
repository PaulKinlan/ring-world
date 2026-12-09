# 2026-12-09 — Standalone Terminator Weather WAT/WASM Lab (`demos/terminator-weather-lab/`)

- **Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/feat-demos-terminator-weather-wasm-lab`
- **Issue Refs:** `Refs #736, #2331`

## What Was Built

1. **`demos/terminator-weather-lab/terminator.wat` & `terminator.wasm` & `wasm.ts`**:
   - Hand-written, zero-import `535 B` (`<= 4,096 B`) IEEE-754 `f64` WAT/WASM kernel computing shadow-square penumbra temperature drop (`evalTempC`) and central-difference terminator wind shear (`stepTerminatorField`), compiled with `/opt/homebrew/bin/wat2wasm`.
   - `wasm.ts` embeds `TERMINATOR_WASM_B64` with pure-JS `atob`-free base64 fallback, `WebAssembly === undefined`/throw fallback, `mem.grow` `try/catch`, and `stepTerminatorFieldTs` bit-exact reference implementation.
2. **`demos/terminator-weather-lab/physics.ts`**:
   - Deterministic Ringworld terminator weather model via `../../packages/detmath/src/index.ts` (`clamp`, `dcos`, `dsin`, `dsqrt`) supporting `Great / Small / Bishop` presets, WASM/TS engine switching, and `NaN`/`-0` sanitization (`normZero`).
3. **`demos/terminator-weather-lab/{index.html,main.ts}`**:
   - Self-contained interactive viewer with ring preset buttons, shadow-square & thermal-inertia sliders, WASM vs TS engine toggle, telemetry grid, and `createElementNS` SVG temperature/shear wave chart (`0` `innerHTML`, `0` `!important`, `:focus-visible`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `role="status"` `aria-live="polite"`, `pagehide`/`pageshow` cleanup).
4. **`demos/terminator-weather-lab/{README.md,physics.test.ts}`**:
   - Rule-6 question + measured numbers, `535 B` disk/B64 parity (`Buffer.compare === 0`), `< 1e-5` (`0.00e+0`) WASM/TS parity, TS fallback verification, `NaN`/`-0` checks, DOM/SVG mount check, and `@arcward/perfkit` `measureBudget` (`0` raw `performance.now()`).

## Verification

- `npx biome check .`: `Checked 2616 files in 839ms. No fixes applied.`
- Strict `tsc --noEmit --allowImportingTsExtensions --types node`: passed with `0` errors.
- `pnpm exec vitest run --dir demos/terminator-weather-lab physics.test.ts`: `1 passed (1)` file, `5 passed (5)` tests in `294ms` (`maxDiff = 0.00e+0`, `4,096`-cell `wasm = 0.0892 ms` vs `ts = 0.1037 ms`, `1.16x` speedup, `factor = 1.00`).
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, content-manifest`.
