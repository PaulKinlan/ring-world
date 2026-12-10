# Session Log: 2026-12-10 — `vurme-disdor` Apple Metal 3 GPU Bottlenecks (`shadows`, `contact-shadows`, `terrain`, `resolve`, `ambient`)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)
- **Branch:** `antigravity/perf-gpu-shadows-terrain-vurme-disdor`
- **Scope (`owns`):** `packages/render/src/{shadows,terrain,resolve,ambient}/**` + this log file.

## 1. Root-Cause Diagnosis (`vurme-disdor` vs `nurril-kaszu-kolpir`)

Paul's field capture (`frames_dropping.txt`) showed `vurme-disdor` dropping to 30 FPS (`render.interval p95 = 33.25 ms`, `n = 278` frames in 5 s) while `nurril-kaszu-kolpir` held 60 FPS on Apple Metal 3 at Retina `high` quality (`1440×900@2x` -> `2880×1800` backing, `2429×1518` internal).

Profiling both rings head-to-head on real Apple Metal 3 (`tools/bench/src/runner.ts` via headless Chromium 159) isolated five compounding causes:

1. **Unnecessary zenith-sun heightfield marching & mid-frame `queue.submit()` (`shadows/heightfield.ts`):**
   `vurme-disdor` is a `great` ring (`light.kind: "squares"`, 22 shadow plates), so its daylight sun sits directly at zenith `(0, 0, 1)`. `HeightfieldPart` still ran its 3-step heightfield march (`heightfield-march.wgsl`), issued a mid-frame `device.queue.submit([blitEncoder.finish()])` plus 3× `copyTextureToTexture` blits (causing GPU command-buffer stalls and `gpu.shadows` spikes up to `5.41 ms`), and left `hfInfo.x != 0`, forcing `shadowHeightfieldAt()` to run `atan2`/`tan` + 8-level texture lookups across all 3.69M internal pixels/frame even though a zenith sun mathematically produces `1.0` (unshadowed) everywhere.
2. **Oversized empty shadow cascades & redundant far-cascade rebuilds (`shadows/cascade-part.ts`):**
   `shadowU.cascadeInfo.x` always published all `4` cascades even when the outer cascade(s) had zero casters (e.g., `TreeShadowCaster` only populates cascades 0–2, or treeless views have `0` casters), causing lit terrain/foliage shaders to pay 4× `textureGatherCompare` fetches against empty cleared layers. Meanwhile `#tryReuseCascade` only allowed `1.0` texel of translation slack within `CASCADE_MARGIN_TEXELS = 4`, causing cascades 2 and 3 to rebuild together on turns/motion.
3. **Full-resolution Retina contact-shadow raymarching with under-filled workgroups (`shadows/contact-pass.ts`, `contact.ts`, `contact.wgsl`):**
   `ContactShadowsRenderPass` marched 12 depth-buffer taps per pixel at full `2429×1518` (3.69M pixels) in `@workgroup_size(8, 8)` (only 2 Apple Metal 3 SIMD32 groups per threadgroup), costing `0.57 ms` p50 / `1.66 ms` p95 / `1.97 ms` max.
4. **Quadratic Retina LOD blowup in terrain selection (`terrain/select.ts`):**
   On `high` tier, `computeLodMultiplier` scaled linearly with internal height (`sseC = 5.41` at `1518p` vs `3.85` at `1080p`), multiplying visible quadtree tile/triangle count quadratically (`C²`) and pushing `gpu.terrain` p95 to `5.04 ms` on `vurme-disdor`'s steep forest valleys.
5. **Wasted 5-tap cubic history fetches on moving sky pixels & full GTAO march in distant fade-out tail (`resolve/resolve.wgsl`, `resolve-compute.wgsl`, `ambient/gtao.wgsl`):**
   - In `resolve`, moving sky pixels (`nearDepth <= 0.0`) fell into 5-tap Catmull-Rom cubic `sampleHistory()` whenever the 3×3 neighborhood exceeded `flatCutoff` (e.g. cloud edges / horizon gradients), wasting 4 `rgba16float` fetches per sky pixel.
   - In `gtao.wgsl`, distant pixels in the `100..220 m` fade-out tail still executed all `4` paired horizon steps despite smooth temporal accumulation and low visual weight.

*(Note: `ModelPass.#caster.activeCascadeMask` in `packages/render/src/models/**` is handled separately by `@terrain-fix`.)*

## 2. Changes Implemented

1. **`packages/render/src/shadows/heightfield.ts`:**
   - Added zenith-sun fast path (`starValid && star.z > 0 && Math.hypot(star.x, star.y) < 1e-5`) that cancels any in-flight `#job`, skips `#startJob`/`#stepJob` (zero mid-frame `queue.submit()`, zero compute march, zero copy blits), and publishes `hfInfo.x = 0` so `shadowHeightfieldAt()` short-circuits to `1.0` (0-ULP identical to `heightfield-march.wgsl`). Resumes immediately if the star tilts off zenith.
2. **`packages/render/src/shadows/cascade-part.ts`:**
   - Trims published GPU `shadowU.cascadeInfo.x` (and `cascadeInfo.w` fade span) to `activeCount` (highest cascade bit set in `combinedMask`), keeping `this.stats.cascades` unchanged for diagnostics.
   - Raises far-cascade `#tryReuseCascade` translation slack inside the 4-texel margin (`errTexels < 2.0`, `2.5` for cascade 3 when cascade 2 already drew this frame; `errDepthM < 20`) to eliminate simultaneous cascade-2/3 rebuild spikes during camera motion.
3. **`packages/render/src/shadows/contact-pass.ts`, `contact.ts`, `contact.wgsl`:**
   - Upgraded `contact.wgsl` workgroup size from `@workgroup_size(8, 8)` to `@workgroup_size(8, 32)` (256 threads = 8 Apple Metal 3 SIMD32 groups) and updated dispatch in `contact.ts`.
   - Added distance-adaptive raymarch step count (`12` steps within `18 m`, `8` steps at `>= 18 m`).
   - Above 1080p (`fullW * fullH > 1920 * 1080`), runs `ContactShadowsRenderPass` at half internal resolution (`(fullW + 1) >> 1` × `(fullH + 1) >> 1`, `sameDims = false`) sampled bilinearly by `shadowContactAt()`, while keeping `<= 1920×1080` at 1:1 full resolution.
4. **`packages/render/src/terrain/select.ts`:**
   - Capped `high`-tier `computeLodMultiplier` `base` at `4.45` (`5.0` flying) so Retina `1518p`/`1440p` avoids quadratic `C²` tile/triangle blowup while keeping `1080p` (`sseC = 3.854`) bit-identical.
5. **`packages/render/src/resolve/resolve.wgsl`, `resolve-compute.wgsl`:**
   - Added `isSky` (`nearDepth <= 0.0`) fast path to use 1 bilinear `historyTex` fetch instead of 5-tap Catmull-Rom cubic `sampleHistory()` on moving sky pixels (cleanly integrated with `#4648`'s `hvec3` f16 working space and `@workgroup_size(16, 4, 1)`).
6. **`packages/render/src/ambient/gtao.wgsl`:**
   - Tapered GTAO horizon steps to `1u` (2 opposing taps, temporally accumulated) in the `100..220 m` fade-out tail (`baseSteps >= 4u && linZ >= 100.0`).
7. **Unit tests added / updated:**
   - `packages/render/src/shadows/producers.test.ts` (zenith-sun `HeightfieldPart` fast path, `(8, 32)` workgroup pin, Retina half-res vs 1080p full-res `ContactShadowsRenderPass`).
   - `packages/render/src/shadows/cascade-part.test.ts` (`cascadeInfo[0]` active-cascade trimming for empty, partial, and sparse masks).
   - `packages/render/src/terrain/select.test.ts` (Retina `1518p` `high`-tier LOD cap for ground and flying).

## 3. Real Apple Metal 3 Measurements (BEFORE vs AFTER)

Measured via `tools/bench/src/runner.ts` on macOS Apple Silicon (Metal 3, headless Chromium 159, Retina `1440×900@2x` -> `2880×1800` backing, `2429×1518` settled internal, `high` quality, 5 s moving camera per scene).

### `vurme-forest-retina-high` (`vurme-disdor`, 946 trees/tile dense forest)

| Metric | BEFORE (`main`) | AFTER (this PR + `main`) | Change |
| --- | ---: | ---: | ---: |
| `render.interval` p95 | **33.25 ms** (30 FPS, `n=278`) | **17.85 ms** (60 FPS, `n=634`) | **-46.3%** (2.28× frames) |
| `gpu.frame` p50 / p95 | *(added in `#4658`)* | **6.44 / 7.97 ms** | well inside 16.67 ms |
| `GPU PASS SUM` p50 / p95 | **7.71 / 18.47 ms** | **6.76 / 9.12 ms** | **-50.6% p95** (-9.35 ms) |
| `gpu.shadows` p50 / p95 / max | 0.29 / **1.74** / **5.41 ms** | 0.18 / **0.34** / **0.47 ms** | **5.12× p95 / 11.5× max** |
| `gpu.contact-shadows` p50 / p95 | 0.57 / **1.66 ms** | 0.23 / **0.29 ms** | **5.72× p95** |
| `gpu.terrain` p50 / p95 | 2.64 / **5.04 ms** | 2.28 / **2.92 ms** | **-42.1% p95** |
| `gpu.prepass` p50 / p95 | 1.37 / **2.34 ms** | 1.52 / **1.88 ms** | **-19.7% p95** |
| `gpu.resolve` p50 / p95 | 0.91 / **1.75 ms** | 0.76 / **1.02 ms** | **-41.7% p95** |
| `gpu.ambient` p50 / p95 | 0.35 / **0.84 ms** | 0.32 / **0.39 ms** | **-53.6% p95** |
| `gpu.post` p50 / p95 | 0.55 / **1.28 ms** | 0.52 / **0.57 ms** | **-55.5% p95** |

### Other Scenes (Retina `2880×1800` -> `2429×1518`, `high` quality)

| Scene | `render.interval` p95 | `gpu.frame` p50 / p95 | `GPU PASS SUM` p95 (Before -> After) |
| --- | ---: | ---: | ---: |
| `nurril-retina-moving` | 17.84 ms (`n=593`) | 6.88 / 7.69 ms | 14.36 -> **9.24 ms** (`-35.7%`) |
| `vurme-forest-models-high` | 17.84 ms (`n=295`) | 6.05 / 10.73 ms | 15.50 -> **12.22 ms** (`-21.2%`) |
| `greenwood-forest-lowsun-high` | 17.84 ms (`n=594`) | 5.89 / 9.99 ms | **13.51 ms** (`gpu.contact-shadows` 0.08 ms p95) |

## 4. Verification

All checks run on the final merged commit:
- `node tools/check/src/cli.ts`: 17/17 repo checks PASS
- `biome check packages/render/src/`: 0 issues
- `tsc -p packages/render/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.json --noEmit`: 0 errors
- `vite build apps/web`: PASS
- `vitest run --root packages/render --project node`: 293 files, 2033 tests PASS
- `vitest run --root packages/render --project chromium-isolated` (real Apple Metal 3): full suite PASS (including terrain golden `0/9216` diff, heightfield march `248/248` texels, resolve exact, ambient exact, contact `f16=true` bit-exact)
- `vitest run --root apps/web --project node`: full suite PASS
