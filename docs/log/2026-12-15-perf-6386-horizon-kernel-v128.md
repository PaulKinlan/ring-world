# 2026-12-15 — Vectorize `horizon-kernel.wat` 8-ray `sLoop` with `4 x f64x2` `v128` SIMD (`Closes #6386`)

- **Branch:** `antigravity/perf-6386-horizon-kernel-v128` (base: `origin/main` `874ffe392`)
- **Author:** `[antigravity render-post]`
- **Files owned:** `packages/render/src/ambient/wasm/**`, `docs/log/2026-12-15-perf-6386-horizon-kernel-v128.md`

## Plan

- Vectorize the 8-ray horizon loop in `packages/render/src/ambient/wasm/horizon-kernel.wat` using `4 x f64x2` `v128` SIMD lanes (`<= 4,096 B` compiled `.wasm`, `0-ULP` parity against the TS reference).
- Recompile `horizon-kernel.wasm` & `bytes.ts` via `node packages/render/src/ambient/wasm/build.ts`, measure before/after `bench:logic` for `ambient.horizon 65x65`, and verify Node + browser + `17/17` visual refs.
