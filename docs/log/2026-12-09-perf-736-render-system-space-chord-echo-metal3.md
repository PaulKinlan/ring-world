# 2026-12-09 — Metal 3 X-ray, Beacon Quad Offload, Hardware Early-Z & `shader-f16` on `SystemSpacePass` & `ChordArcPass` (plus Pareto-Optimal X-ray of `SkyLivingArtefactPass` & `EchoStonesPass`)

- **Tool / Model:** Antigravity (`light` swarm worker, `gemini-4-neon-high`)
- **Branch:** `antigravity/perf-736-render-system-space-chord-echo-metal3`
- **Tracking:** `Refs #736, #2280`
- **Files owned & modified:**
  - `packages/render/src/system-space/system-space.wgsl`
  - `packages/render/src/system-space/pass.ts`
  - `packages/render/src/system-space/system-space.test.ts`
  - `packages/render/src/system-space/pass.browser.test.ts`
  - `packages/render/src/chord-arc/chord-arc.wgsl`
  - `packages/render/src/chord-arc/pass.ts`
  - `packages/render/src/chord-arc/pass.test.ts`
  - `docs/log/2026-12-09-perf-736-render-system-space-chord-echo-metal3.md`
  - *(Zero edits to `packages/render/src/sky-living-artefact/*`, `packages/render/src/echo-stones/*`, `placement.ts`, `wasm/`, `index.ts`, `packages/core`, `apps/`, or lockfiles.)*

## What we measured & changed

### 1. `SystemSpacePass` (`packages/render/src/system-space/`) — **KEPT (`-33.8%..-41.5%` Metal 3 win @ `>= 99.9999% <= 1e-3`, `0` NaNs)**

#### Metal 3 X-ray findings
1. **Per-pixel beacon/arc ray-glow dominated `57.2%` of the fullscreen raytrace:** `X_nogatesarc` dropped fullscreen time by **`-57.2%`** because all 8 Builders' Gate beacons (`gatePos[0..3]`) and launch-arc markers (`arcPts[0..3]`) evaluated `rayPointGlow(...)` across every fullscreen pixel (`3.69M` pixels at `1440p`) even though all 8 cones combined cover `< 0.5%` of the viewport.
2. **Same-pass instanced additive beacon quad offload (`vsBeacon` / `fsBeacon`):** Under both `ALPHA_BLEND` (`src-alpha / one-minus-src-alpha`) and `OPAQUE` targets, adding `beaconColor * blendAlpha` via an additive (`one / one`, alpha `zero / one`) draw inside the **same** render pass is algebraically identical to summing `beaconColor` in `fs`, because the base space/ring color is strictly non-negative. Offloading active beacons to `draw(6, instCount, 0, firstInst)` using tight NDC cone bounds while specializing the fullscreen triangle with `SS_HAS_GATES = 0, SS_HAS_ARC = 0` eliminates all 8 per-pixel glow evaluations from the fullscreen pass while keeping the inline fallback active during async pipeline warm-up.
3. **Additional fullscreen shader cleanups + conditional `shader-f16`:**
   - Replaced `discard;` on `blendAlpha <= 0.002` with `return vec4<f32>(0.0);` (bit-exact under `ALPHA_BLEND`, removes Metal 3 TBDR discard flag).
   - Replaced `pow(max(mu, 1e-6), 0.55)` with `exp2(log2(max(mu, 1e-6)) * 0.55)` (zero `pow()` calls).
   - Deferred `invACyl = 1.0 / aCylRaw` behind `if (discMain >= 0.0 || discSh >= 0.0)` and guarded the corona `sqrt` with `closestSq < maxCoronaR * maxCoronaR`.
   - Added `buildSystemSpaceShaderWgsl(useF16)` (`enable f16; alias ssf16 = f16; alias ssvec3 = vec3<f16>;` on `device.features.has('shader-f16')` with pure-`f32` fallback `SYSTEM_SPACE_SHADER_WGSL`) for bounded ecliptic/ring shading while keeping bright star disk/ray math in `f32`.
   - Upgraded BOTH coalesced and standalone `beginRenderPass` to 5-arg `applySharedColorViewport(...)`.

#### Clock-locked Apple Metal 3 throughput ABBA & `rgba16float` parity (`apple metal-3`, `gpuErrors=[]`)

| Mode & Resolution | Variant | `origin/main` (ms) | Optimized (ms) | Delta | `<= 1e-3` Parity | `> 1e-3` ch | NaNs | `maxAbs` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `2560x1440` Blend | `beaconQuad_f16` | `0.5102` | `0.3208` | **`-35.61%`** | **`99.9999%`** | `9 / 14.7M` | `0` | `1.953e-3` |
| `2560x1440` Blend | `beaconQuad_f32` | `0.5575` | `0.3343` | **`-33.77%`** | **`100.0000%`** | `0` | `0` | `9.766e-4` |
| `2560x1440` Opaque | `beaconQuad_f16` | `0.5101` | `0.2979` | **`-41.33%`** | **`100.0000%`** | `6 / 14.7M` | `0` | `1.953e-3` |
| `2560x1440` Opaque | `beaconQuad_f32` | `0.5105` | `0.3061` | **`-40.22%`** | **`100.0000%`** | `0` | `0` | `9.766e-4` |
| `1920x1080` Blend | `beaconQuad_f16` | `0.3264` | `0.2124` | **`-34.49%`** | **`100.0000%`** | `3 / 8.3M` | `0` | `1.953e-3` |
| `1920x1080` Blend | `beaconQuad_f32` | `0.5384` | `0.2842` | **`-41.48%`** | **`100.0000%`** | `0` | `0` | `9.766e-4` |

Live `pass.browser.test.ts` on Apple Metal 3: `1920x1080 p50 = 0.1630 ms`, `2560x1440 p50 = 0.3167 ms`.

---

### 2. `ChordArcPass` (`packages/render/src/chord-arc/`) — **KEPT (`-13.5%..-36.9%` Metal 3 win @ `100.0000% <= 1e-3`, `0` NaNs)**

#### Metal 3 X-ray findings & changes
1. **Hardware reversed-Z Early-Z (`override CA_HW_DEPTH: bool = false;`):** `X_nodepth` showed `-50.3%` fragment cost in per-pixel `textureDimensions` + `textureLoad(depthTex)`. Specialized the `readOnlyDepth` pipeline (`depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, `CA_HW_DEPTH = 1`) with an exact `+2e-5 * clip.w` reversed-Z clip bias in `vs`, dead-code-stripping `textureLoad(depthTex)` on both coalesced `hasReadOnlyDepth` and standalone passes (keeping `CA_HW_DEPTH = 0` software depth fallback for depthless `sharedColorPass`).
2. **Removed all 5 `discard;` statements** (`return vec4<f32>(0.0);` is bit-exact under additive `one / one` + `zero / one` blending), replaced all 7 `exp(...)` calls with `exp2(... * LOG2_E)`, kept pure `f32` (`f16` regressed `+16.36%` and dropped parity to `99.915%` in R1), uploaded only active `packed.instances * 48` bytes to storage, and upgraded BOTH coalesced and standalone passes to 5-arg `applySharedColorViewport(...)` inside nested `try/finally`.

#### Clock-locked Apple Metal 3 throughput ABBA & `rgba16float` parity (`apple metal-3`, `gpuErrors=[]`)

| Resolution & Scene | Variant | `origin/main` (ms) | Optimized (ms) | Delta | `<= 1e-3` Parity | `> 1e-3` ch | NaNs | `maxAbs` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `2560x1440` Open Sky | `hwDepth` (`CA_HW_DEPTH=1`) | `0.1210` | `0.1020` | **`-15.72%`** | **`100.0000%`** | `0` | `0` | `1.221e-4` |
| `2560x1440` Occluded | `hwDepth` (`CA_HW_DEPTH=1`) | `0.1155` | `0.0729` | **`-36.87%`** | **`100.0000%`** | `0` | `0` | `0` |
| `2560x1440` Occluded | `softExp2` (`CA_HW_DEPTH=0`) | `0.1153` | `0.0869` | **`-24.66%`** | **`100.0000%`** | `0` | `0` | `1.221e-4` |
| `1920x1080` Open Sky | `hwDepth` (`CA_HW_DEPTH=1`) | `0.0828` | `0.0716` | **`-13.52%`** | **`100.0000%`** | `0` | `0` | `1.526e-5` |

---

### 3. `SkyLivingArtefactPass` & `EchoStonesPass` — **PARETO-OPTIMAL (`< 5%` on Metal 3 ABBA; left untouched with `0` churn)**

- **`SkyLivingArtefactPass` (`0.092 ms @ 1080p`, `0.159 ms @ 1440p`):** Already uses hardware `depthCompare: 'equal'` Early-Z, tight frustum-culled NDC quads, and `SIG_KIND_MASK` specialization. Early cone reject + `exp2` measured `-2.68%` at `1440p` and `+8.07%` at `1080p` (`f16` `+9.89%`/`+8.79%`) -> left untouched (`0` churn).
- **`EchoStonesPass` (`0.113 ms @ 1080p`, `0.206 ms @ 1440p`):** Already uses vertex `ECHO_CULLED_CLIP`, zero `discard;`, and `ECHO_AMBIENT_SAMPLE` / `ECHO_REDUCED_MOTION` specialization. `noamb + exp2` measured `-6.43%` at `1440p` but `+6.48%` regression at `1080p`, while `f16` pulse-ring math failed `99.99%` parity (`95.4%..98.6%`) -> left untouched (`0` churn).

## Verification

- `biome check packages/render/src/system-space packages/render/src/chord-arc`: clean (`9` files).
- `@arcward/render tsc --noEmit`: `0` errors.
- `@arcward/render vitest run --project node src/system-space/ src/chord-arc/ src/sky-living-artefact/ src/echo-stones/`: `7/7` files, `46/46` tests PASS.
- `CI=1 @arcward/render vitest run --project chromium-isolated --no-file-parallelism src/system-space/pass.browser.test.ts src/chord-arc/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` (real Apple Metal 3): `3/3` files, `4/4` tests PASS (`2.24s`).
- `node tools/check/src/cli.ts` & `@arcward/web build`: verified after rebasing onto latest `origin/main`.
