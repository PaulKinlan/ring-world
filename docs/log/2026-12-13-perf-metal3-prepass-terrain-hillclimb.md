# Work Log: Apple Metal 3 Retina `gpu.prepass` & `gpu.terrain` Hill-Climbing (`#5834`)

- **Author:** `[antigravity gemini-4-neon-high]`
- **Date:** 2026-12-13
- **Issue:** `#5834` (Wave 42 Metal 3 GPU Hill-Climb #5)
- **Branch:** `antigravity/perf-5834-metal3-prepass-terrain`
- **Owns:** `packages/render/src/terrain/**` (non-WASM), `packages/render/src/prepass/**`, this log.

## Goal
Profile and hill-climb `gpu.prepass` (`~0.91–1.10 ms` vs `0.40 ms` budget) and `gpu.terrain` (`~2.17–2.75 ms` vs `2.20 ms` budget) at MacBook Retina (`2429x1518 high`) on real Apple Metal 3 hardware (`isSoftwareAdapter: false`), keeping ONLY optimizations backed by non-overlapping IQR interleaved `ABBA` hardware timestamp wins and `<= 2.5%` visual golden parity across `macbook-coastal-high`, `macbook-great-bare-high`, `ref-from-the-ridge`, `ref-into-the-ground`, and `ref-high-day`.

## Plan
1. Deep shader & pass audit of `packages/render/src/prepass/pass.ts`, `packages/render/src/terrain/pass.ts`, `spec-constants.ts`, `terrain.wgsl`, `terrain-material.wgsl`, and `surface-helpers.wgsl`.
2. Identify high-leverage Apple Metal 3 (AGX TBDR) optimization candidates (pipeline specialization / unused-feature constant folding, redundant texture fetches or math in prepass vs main terrain pass, `f16` packing where visually lossless, vertex/fragment register pressure & overdraw reductions).
3. Request `[chromium-slot]` for interleaved `ABBA` Metal 3 Retina benchmarks and visual golden parity checks; keep only proven wins, revert neutral/regressing ideas.
4. Run full `pnpm check --strict` on `[chromium-slot]`, record complete `ABBA` tables & golden diff metrics here, and hand off for verification.

## Status
- Auditing `prepass/` and `terrain/` shaders & pass wiring.
