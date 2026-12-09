# 2026-12-09 — Guard `nearP.w`, `jewelDir` normalize, and standalone `beginRenderPass` view cleanup in `SkyDelightersPass` (`#1559`)

- **Tool / model:** `antigravity gemini-4-neon`
- **Issue:** `#1559` (`found`, `bug`)
- **Branch:** `antigravity/fix-1559-sky-delighters-guards`

## What changed

1. **`packages/render/src/sky-delighters/delighters.wgsl`:**
   - Guards `nearP.xyz / nearP.w` in `vs()` via `let validW = abs(nearP.w) > 1e-6; let safeW = select(1.0, nearP.w, validW); out.ray = select(vec3<f32>(0.0, 0.0, 1.0), nearP.xyz / safeW, validW);` (no eager div-by-zero UB).
   - Guards `jewelDir` in `evalCoronaQuad()` via `inverseSqrt(max(jewelLen2, 1e-8))` + `select(starDir, ..., jewelLen2 > 1e-8)`.
2. **`packages/render/src/sky-delighters/pass.ts`:**
   - Moves standalone `#color.view`/`#depth.view` assignment and `beginRenderPass(this.#passDesc)` inside `try/finally` (`pass?.end()` + unconditional clearing of `#color.view` and `#depth.view`) so a `beginRenderPass` throw never retains destroyed views.
3. **`packages/render/src/sky-delighters/pass.test.ts`:**
   - Adds regression assertions for both WGSL guards and standalone `beginRenderPass` throw view cleanup.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `@arcward/render` `tsc --noEmit` & `biome check .` (`434` files, `0` issues): PASS
- `@arcward/render` Node Vitest `src/sky-delighters/`: **3/3 files, 16/16 tests PASS** (`737 ms`)
- `@arcward/render` Chromium WebGPU `src/sky-delighters/pass.browser.test.ts` (Apple Metal 3): **1/1 file, 3/3 tests PASS** (`386 ms`, warm frame CPU `0.118 ms`)
