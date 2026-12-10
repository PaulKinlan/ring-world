# Session log: 2026-12-10 — Core Bare-`/` Live Explorer & AI-Agent Avatars Render Pass Polish (`packages/render/src/avatars/**`)

- **Agent / Model:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Branch:** `antigravity/feat-render-avatars-polish`
- **Scope:** Strictly inside `packages/render/src/avatars/**` (`avatars.ts`, `avatars.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`) + this log file. Zero changes to `packages/core`, `packages/render/src/index.ts`, any other render pass, prior logs, or `pnpm-lock.yaml`.

## What was fixed and polished

1. **Hardware `shader-f16` ALU & `NaN`/`+Inf`-safe hue-preserving HDR cap (`avatars.wgsl`, `pass.ts`):**
   - Added `buildExplorerAvatarsShaderWgsl(useF16?)`, `EXPLORER_AVATARS_SHADER_WGSL`, and `EXPLORER_AVATARS_SHADER_F16_WGSL` (`enable f16; alias avf16 = f16; alias avvec3 = vec3<f16>;`).
   - Added `const AVATAR_HDR_CAP: f32 = 2.4` and `NaN`/`+Inf`-safe hue-preserving `clampAvatarHdr(rgb: vec3<f32>) -> vec3<f32>` at the fragment exit, plus `[0, 64]` pre-cast clamps before `avvec3`/`avf16` color & highlight math so additive silhouettes and AI-Agent diamond emblems stay strictly finite on Apple Metal 3 `shader-f16` (zero `pow()`, zero `exp()`, zero `discard;`, zero derivatives, ordered `smoothstep`).
   - Parallelized `depthless` and `readOnlyDepth` pipeline creation via `Promise.all`, exposing `usingF16` and `lastUsedF16` (committed after the async `#initToken` guard and reset cleanly in `destroy()`).
2. **True `0`-byte steady-state `reducedMotion` upload skip (`avatars.ts`, `pass.ts`):**
   - Fixed `packExplorerAvatarsInto` to freeze `uniforms[1]` (`timeS`) to `0` when `reducedMotion === true` (previously `uniforms[1]` advanced every frame even under `reducedMotion`).
   - Added zero-allocation `#lastUploadedUniforms` / `#lastUploadedStorage` upload deduplication and `lastUploadedBytes` telemetry in `ExplorerAvatarsPass`, skipping redundant `writeBuffer` calls -> **`lastUploadedBytes === 0`** on steady-state `reducedMotion` frames.
3. **Defaulted O'Neill Option B `3L+3W` habitat helpers & options-capable factory (`avatars.ts`, `pass.ts`):**
   - Exported `AVATAR_HDR_CAP = 2.4`, `AVATAR_ONEILL_SEAM_MARGIN = 0.015`, zero-alloc `avatarOneillBandPairCount(ring)` (normalizing explicit `>= 2` and omitted/non-finite `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'` to `3` pairs, keeping open rings & Option A `bands <= 1` at `0`), and multi-tile `isAvatarPosInOneillWindow(ring, pos)` (`absS(pos)` + `floorMod`, seam margin).
   - Added `ExplorerAvatarsPassOptions`, named `createExplorerAvatarsPass(opts?)` (preserving default `RenderPassFactory`), safe numeric WebGPU bitflags, and `ctx?.ring ?? this.#ring` fallback.

## Verification & measurements

- **Static checks & linting:**
  - `./node_modules/.bin/biome check packages/render/src/avatars/`: **4 files, 0 issues**
  - `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
  - `node tools/check/src/cli.ts`: **17/17 PASS**
- **Node unit tests (`vitest --project node src/avatars/ src/frame/passes.test.ts`):**
  - **2/2 files, 9/9 tests PASS** (`1.07 s`, zero global WebGPU enum stubs, `lastUploadedBytes === 0` on steady-state `reducedMotion`).
- **Real Apple Metal 3 WebGPU browser tests (`vitest --project chromium-isolated src/avatars/pass.browser.test.ts`):**
  - **1/1 file, 2/2 tests PASS** (`168 ms`, `f32` & `shader-f16` `getCompilationInfo()` zero errors, `usingF16 = true`, `lastUsedF16 = true`, `sw = false`, `0` GPU validation errors, `lastUploadedBytes === 0` & `0`-pixel diff over `+60 s` on `96`-instance `reducedMotion` swarm; **1080p high `128`-instance full-agent benchmark: `p50 = 0.2837 ms`, `p95 = 0.2868 ms`**).
