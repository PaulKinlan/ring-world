# 2026-12-10 — Ambient Occlusion Pipeline Polish (`packages/render/src/ambient/**`)

- **Tool / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-ambient-polish`
- **Scope:** Strictly `packages/render/src/ambient/**` + this session log. Zero edits to `packages/core`, `packages/render/src/index.ts`, other render passes, prior logs, or `pnpm-lock.yaml`.

## What changed

1. **Replaced 5 Metal-3-unsafe `x == x` `NaN` checks with ordered-comparison guards (`gtao.wgsl`, `pass.ts`, `horizon.wgsl`):**
   - Under Apple Metal 3 `-ffast-math`, self-equality (`ao == ao`, `linZ == linZ`, `packed.x == packed.x`, `v == v`, `raw4 == raw4`) can fold to constant `true`, bypassing `NaN` sanitization.
   - Replaced all 5 checks across `gtao.wgsl` (`packAoDepth`), `AMBIENT_BLIT_WGSL` (`fsBlitAmbient`), and `AMBIENT_PACK_R8_WGSL` (`loadAoScalar` and vectorized `csPackR8`) with ordered-comparison `select(1.0, clamp(v, 0.0, 1.0), v >= 0.0)` / `raw4 >= vec4<f32>(0.0)` guards.
   - Guarded `horizon.wgsl` final `ao` output with `let rawAo = ...; let ao = select(1.0, clamp(rawAo, 0.0, 1.0), rawAo >= 0.0);`.
2. **Zero bare WebGPU enum globals (`horizon.ts`):**
   - Guarded `GPUShaderStage.COMPUTE` and `GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST` in `HorizonOcclusionBaker.create()` with spec bitflag fallbacks so the entire `ambient/` subsystem runs in Node/headless harnesses with zero WebGPU global stubs.
3. **`shader-f16 -> f32` compute pipeline compile fallback & `lastUsedF16` mirror (`pass.ts`):**
   - Wrapped `shader-f16` GTAO + temporal bilateral compute compilation in `try / catch`, falling back cleanly to `GTAO_SHADER_WGSL` (`f32`, `usingF16 = false`) if a driver rejects `shader-f16` compilation while reusing the single `csPackR8` pipeline promise.
   - Exposed `lastUsedF16` mirroring `usingF16` (reset to `false` on `destroy()`).
4. **Bit-exact uniform upload deduplication (`pass.ts`, `horizon.ts`):**
   - Added zero-allocation `Uint32Array` `#lastUploadedUniformU32` caching to `AmbientPass.#uploadUniforms()` and `HorizonOcclusionBaker.encode()` so steady-state `reducedMotion` frames and repeated identical horizon bakes skip `queue.writeBuffer(...)` and report `lastUploadedBytes === 0` (reset cleanly on `init()`, disable, and `destroy()`).
5. **Tests (`gtao.test.ts`, `horizon.test.ts`, `pass.browser.test.ts`):**
   - Pinned Metal-3-safe ordered `>= 0.0` guards (and asserted zero `x == x` regressions), `0`-byte steady-state upload deduplication, zero-stub `HorizonOcclusionBaker`, and `shader-f16 -> f32` compile fallback + `lastUsedF16` mirror in Node and real Apple Metal 3 WebGPU browser tests.

## Verification & Measurements

- `./node_modules/.bin/biome check packages/render/src/ambient/`: **14 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/render --project node src/ambient/ src/frame/passes.test.ts`: **5/5 files, 32/32 PASS (`1.20 s`, WASM horizon `2.220 ms vs 5.088 ms = 2.29x`)**
- `./node_modules/.bin/vitest run --root packages/render --project chromium-isolated src/ambient/pass.browser.test.ts src/ambient/wiring.browser.test.ts`: **2/2 files, 11/11 PASS on `apple metal-3` (`2.29 s`, `flat-plane warm encode CPU = 0.010 ms`, `footAo = 0.737`, `openAo = 1.000`, `behindEdgeAo = 1.000`, `lastUploadedBytes === 0` steady-state `reducedMotion`, `0` GPU validation errors)**
- `./node_modules/.bin/vite build apps/web`: **PASS**
