# Session Log: Sea-Traffic WASM Placement Kernel (`#736`, `#7974`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`ui-craft`)
- **Branch:** `antigravity/perf-wasm-render-sea-traffic-kernel`
- **Scope (`owns`):** `packages/render/src/sea-traffic/wasm/*`, hook in `packages/render/src/sea-traffic/placement.ts`, and this session log (`0` edits to `pass.ts`, `*.wgsl`, `mesh.ts`, `index.ts`, `public.ts`, `packages/core`, lockfile, or workflows).

## What was built
1. **Hand-written WAT kernel (`packages/render/src/sea-traffic/wasm/sea-traffic-kernel.wat`):**
   - `<= 4,096 B` compiled (`2,508 B`), `0` WASM imports, static `1`-page (`65,536 B`, `0` `memory.grow`) linear memory.
   - Implements `prepareCells` (`i64` Great-Ringworld `cs`/`cu` hashing & wrap, `spawnU < 0.32`, Option B window strip `120 m` exclusion, `deltaAlong`, range & FOV cone culling), `beginVessel`, `evalVesselPos` (`24 m` Option B vessel strip exclusion & `vTs0`/`vS`), and `packVessel` (3D distance fade, hull/sail palette encoding, `12`-float output into `OUT_INSTANCES`).
2. **Deterministic builder & runtime (`build.ts`, `bytes.ts`, `runtime.ts`):**
   - Enforces `<= 4,096 B` & `0` imports, decodes via pure-JS `B64_LUT` (`atob`-free), preserves exact `groundSampler` short-circuit call sequence, and falls back to pure TS if `WebAssembly` is missing/blocked or inputs exceed static limits.

## Verification & Measurements
- `node packages/render/src/sea-traffic/wasm/build.ts --check`: passed (`sea-traffic-kernel.wasm: 2508 bytes (<= 4096)`).
- `pnpm exec biome check --write` (`5` files): passed.
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/sea-traffic/`: `2` test files (`10` tests) passed:
  - `0`-ULP `Uint32Array` bitwise + exact `groundSampler` call-sequence parity verified across `great`, wrap seams, `islandThree`, `islandThreeBanded` (`bands: 6` & `3`), `syntheticHeightRaw`, `NaN`/`±Infinity`/`-0`, and missing/CSP-blocked `WebAssembly` fallback.
  - `[sea-traffic wasm perf] 50x pack`: `ms=0.3516ms` (`norm=0.3516ms`, `perFrame=0.0070ms`, `factor=1.00`, budget `< 5.0 ms`, Rule-9 CI assert `< 50.0 ms`).
  - `[sea-traffic] CPU pack`: `ms=0.0153ms` (`normalised=0.0153ms`).
- `node tools/check/src/cli.ts`: `16/16` checks passed.
- `pnpm --filter @arcward/web run build`: passed (`1.45s`).
