# 2026-12-10 — M3 Coastal Reef Shoals & Gliding Manta Silhouettes Polish (`?flags=reef-shoals`, order 285)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)  
**Branch:** `antigravity/feat-render-reef-shoals-polish`  
**Scope:** Strictly `packages/render/src/reef-shoals/**` + this log file.

## What was changed

1. **`packages/render/src/reef-shoals/placement.ts`:**
   - Exported `REEF_SHOALS_HDR_CAP = 1.35` and `reefShoalsOneillBandPairCount(ring)` to normalize O'Neill Option B band pairs cleanly: even (`6 -> 3`), odd (`3 -> 3`), Option A (`bands <= 1` or open rings -> `0`), and **defaulted Option B** (`ends: 'caps'` with omitted `bands` and `generator: 'oneill-banded-v1'` -> `3`).
   - Updated `isReefInOneillWindow(ring, absSM)` to use `reefShoalsOneillBandPairCount(ring)` (fixing missed window-strip exclusion on defaulted `oneill-banded-v1` rings) and exported multi-tile `isReefPosInOneillWindow(ring, pos)` (`absS(pos)`).
   - Updated `packReefShoalsInto` cache key to key on `reefShoalsOneillBandPairCount(ring)` so switching from Option A to defaulted Option B immediately invalidates cached anchors, and guarded non-finite `camAbsS`/`camU`.
   - Extended `ReefShoalsPassStats` with `lastUsedF16` and `lastUploadedBytes`.
2. **`packages/render/src/reef-shoals/reef-shoals.wgsl`:**
   - Added `const RS_HDR_CAP: f32 = 1.35;` and `NaN`-safe hue-preserving `clampReefShoalHdr(rgb, capIn)` fed via `rsParams.timing.w`, routing both manta ray and fish shoal fragment outputs through it.
   - Replaced all three `discard;` statements with premultiplied `return vec4<f32>(0.0);` (since `depthWriteEnabled: false` and blend is `one / one-minus-src-alpha`), preserving Metal TBDR Early-Z with identical zero color/alpha contribution.
   - Added pre-cast range clamps on `quadUv`, `traits` (`kind`, `hueSeed`, `phase`, `vis`), `daylight`, and `sunTint` (`[0, 64]`) so `shader-f16` varyings stay strictly finite and overflow-free.
   - Kept zero `pow()`, zero derivatives (`dpdx`/`dpdy`/`fwidth`), ordered numeric `smoothstep(lo < hi)`, and exact `22.4` `reducedMotion` freeze.
3. **`packages/render/src/reef-shoals/pass.ts`:**
   - Exported `REEF_SHOALS_HDR_CAP`, `REEF_SHOALS_PASS_ORDER`, prebuilt `REEF_SHOALS_SHADER_F16_WGSL`, `deviceHasShaderF16`, `ReefShoalsPassOptions`, and typed `createReefShoalsPass(opts?)` (alongside default `RenderPassFactory`).
   - Added `enabled`, `reducedMotion`, and `usingF16` getters, committing `#usingF16` after both async init guards and resetting it cleanly in `destroy()` and at the top of `encode()`.
   - Added zero-allocation steady-state instance upload deduplication (`#uploadedInstances` + `#uploadedCount`) and `lastUploadedBytes` telemetry, achieving exact `0`-byte GPU uploads on steady-state `reducedMotion` frames.
   - Added `.catch(() => device.createRenderPipeline(pipelineDesc))` sync fallback on `createRenderPipelineAsync`.
   - Hardened `encode()` with `!ctx?.view`, `!ctx.frameUniforms`, `const ring = this.#ring ?? ctx.ring ?? null`, read-only depth coalescing (`shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth)`), and pre-`writeBuffer` standalone target/encoder guards.
   - Applied unified 5-arg `applySharedColorViewport(pass, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)` on **both** coalesced and standalone paths inside nested `try / finally` view cleanup.
4. **Tests (`pass.test.ts` & `pass.browser.test.ts`):**
   - Expanded Node tests to verify comment-stripped WGSL invariants (`f32` & `shader-f16`, zero `discard;`, `RS_HDR_CAP`, `clampReefShoalHdr`, ordered `smoothstep`), defaulted Option B + multi-tile + cache invalidation, `0`-byte steady-state `reducedMotion` upload deduplication, standalone HiFi-TAA `640×360` viewport + `rp.end()` throw view cleanup, zero-`writeBuffer` incomplete standalone guard, read-only depth coalescing without standalone views, async pipeline `.catch` fallback, and `usingF16`/`lastUsedF16` lifecycle.
   - Expanded real WebGPU browser tests to use shared `isSoftwareWebGpuAdapter(adapter)` and verify defaulted Option B `0`-draw/`0`-px exclusion, `usingF16`/`lastUsedF16` parity, and `0`-byte steady-state `reducedMotion` uploads on Apple Metal 3.

## Verification & Measurements

- **Biome:** `./node_modules/.bin/biome check packages/render/src/reef-shoals/` — `0` errors/warnings.
- **TypeScript:** `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit` — `0` errors.
- **Repo checks:** `node tools/check/src/cli.ts` — all 17 checks passed (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene, pr-quality-guards`).
- **Node Vitest (`src/reef-shoals/pass.test.ts`):** `5/5` passed — CPU warm pack `ms=0.0065`, `normalised=0.0065` (budget `< 0.25 ms` real / `2.5 ms` CI 10x).
- **Real Apple Metal 3 Chromium WebGPU (`src/reef-shoals/pass.browser.test.ts`):** `3/3` passed (`f16=true, sw=false, drawn=124, calls=1`):
  - `gpu.reef-shoals 1080p high`: **`p50 = 0.1447 ms`**, **`p95 = 0.1517 ms`** (`n=16`, `0` WebGPU validation errors, `0`-px `reducedMotion` freeze with `lastUploadedBytes === 0`, defaulted Option B window strip `0`-draw/`0`-px exclusion).
