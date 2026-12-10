# 2026-12-10 — Core Ground Cover & Rocks F16 Overflow, Defaulted Option B & Tracked Pipeline Polish (`packages/render/src/groundcover/**`)

- **Agent / Model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-groundcover-polish`
- **Scope:** Strictly `packages/render/src/groundcover/{groundcover.wgsl,rock.wgsl,cell.ts,pass.ts,cell.test.ts,pass.test.ts,pass.browser.test.ts}` + this session log (zero edits to `packages/core`, `packages/render/src/index.ts`, any other pass, prior logs, or `pnpm-lock.yaml`).

## What changed
1. **Prevent Apple Metal 3 `shader-f16` overflow (`+Inf -> NaN`) and harden `gcHdrClamp` / `rockHdrClamp` (`groundcover.wgsl`, `rock.wgsl`, `pass.ts`):**
   - Sanitized `frame.sunDir.w` and `frame.sunColor.rgb` against `NaN`/`< 0`/`+Inf` in both `groundcover.wgsl` and `rock.wgsl`.
   - Pre-clamped `sunColH = gcvec3(min(sunCol, vec3<f32>(16.0)))`, `albH = gcvec3(clamp(alb, 0, 4))`, and `colH = gcvec3(clamp(in.col, 0, 4))` (wired into both standalone and hooked `GC_LIT_HOOKED` shading) so `sunColH * sunColH` (`<= 256`) never overflows `f16` (`65504 -> +Inf -> NaN`) on Apple Metal 3.
   - Hardened both `gcHdrClamp(rgb)` and `rockHdrClamp(rgb)` against `NaN` and `+Inf` (`select(0.0, rgb.c, rgb.c == rgb.c)`, bounded to `[0.0, 1e20]` before hue-preserving `3.2 / max(peak, 3.2)` scaling), keeping exact hue ratios even at `1e6` star radiance while staying bit-identical on `[0, 3.2]` (zero `pow()`).
2. **Defaulted O'Neill Option B (`oneill-banded-v1` omitted `bands`) glass-bay exclusion (`cell.ts`, `pass.ts`):**
   - Exported zero-allocation `groundCoverOneillBandPairCount(ring)` (module-level `DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const`, returning `3` pairs `3L+3W` for omitted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'`, `0` on open rings & Option A) and multi-tile wrap-safe `isGroundCoverPosInOneillWindow(ring, pos)`, re-exported from `pass.ts` and wired into `GroundCoverPass`.
3. **Prebuilt F32/F16 shaders, safe numeric WebGPU bitflags & tracked async pipelines (`pass.ts`):**
   - Exported prebuilt `GROUNDCOVER_SHADER_WGSL` and `GROUNDCOVER_ROCK_SHADER_WGSL` alongside the F16 constants so `init()` performs zero runtime shader assembly.
   - Replaced bare `GPUShaderStage.*`, `GPUBufferUsage.*`, and `GPUMapMode.*` globals in `GroundCoverPass` with safe numeric bitflag fallbacks (`GPU_STAGE_*`, `GPU_BUF_*`, `GPU_MAP_READ`).
   - Added `pendingSpecializedPipelineCount` and `waitForPendingPipelines()` on `GroundCoverPass` (settled in `finally` and reset in `destroy()`).

## Verification
- `./node_modules/.bin/biome check packages/render/src/groundcover/`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/render` Node Vitest (`src/groundcover/` + `src/frame/passes.test.ts`): **5/5 files, 31/31 PASS**
- Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/groundcover/pass.browser.test.ts`): **1/1 file, 11/11 PASS (`6.15 s`, `1080p high` GPU timestamps `p50 = 0.8103 ms`, `p95 = 1.4035 ms`, `0` GPU validation errors, `usingF16 === true`, `waitForPendingPipelines() -> 0`, finite hue-preserved `1e6` HDR grass & rocks, defaulted `oneill-banded-v1` glass-bay fast-skip + land draw, exact `0`-px `reducedMotion` freeze)**.
