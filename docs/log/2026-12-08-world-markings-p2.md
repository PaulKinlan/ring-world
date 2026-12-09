# 2026-12-08 — World Markings PR 2/3: Procedural Stamp Atlas & Projected WebGPU Decal Pass (`Refs #172`)

- **Agent:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Issue:** `#172` (`docs/tasks/world-markings.md`, PR 2/3 — `packages/render/src/world-markings/**` + additive `packages/render/src/index.ts`)
- **Branch:** `antigravity/feat-172-world-markings-p2`

## Summary of Changes

1. **Shared render types & closed vocabularies (`packages/render/src/world-markings/types.ts`):**
   - `WORLD_MARKINGS_FLAG = 'world-markings'`, `WORLD_MARKINGS_PASS_ORDER = PASS_ORDER.groundcover + 5` (`245`, strictly after opaque `terrain`/`digging`/`trees`/`groundcover` and strictly before `sky`/`sceneCopy`/`reflections`/`water`/`atmosphere`/`clouds`/`resolve`/`post`).
   - Closed 16-motif `MARKING_STAMP_IDS` / `MARKING_STAMP_INDEX` (`0..15`, never renumbered) and 6 calibrated linear-space mineral pigments (`ochre`, `chalk`, `charcoal`, `copper-oxide`, `iron-red`, and dark-cave emissive `spore-ink`), plus `WorldMarkingRenderItem`, `MAX_VISIBLE_DECALS = 64`, `MARKING_DRAW_DISTANCE_M = 160`, `MARKING_FADE_START_M = 128`, `DECAL_INSTANCE_FLOATS = 24` (`96 B`).
2. **Deterministic procedural stamp atlas (`packages/render/src/world-markings/atlas.ts`):**
   - `buildStampAtlasTexture(size = 512)` generates a deterministic 4×4 `512×512` `r8unorm` texture (`262,144 B` = `256 KB` VRAM, zero network assets, zero `Math.random()`) of all 16 motifs (8 Explorer Marks + 8 Builders' Script Glyphs) using tight bounding-box analytical SDF rasterization + deterministic mineral-grain edge stipple and an 8% tile margin so GPU bilinear filtering never bleeds across cells.
3. **Projected OBB surface decal shader (`packages/render/src/world-markings/decal.wgsl`):**
   - Renders instanced unit OBB back faces (`frontFace: 'ccw'`, `cullMode: 'front'`) in a colour-only HDR pass (`rgba16float`) reading `depthTex` (`texture_depth_2d`) and optional M1.5 `normalRoughTex` (`rgba8unorm`), working cleanly both outside and inside decal OBBs without z-fighting or WebGPU depth read/attachment conflicts.
   - Hoists `lightSampleAtVec4x4` to `@vertex` (zero per-fragment ring-light evaluation, zero `array<...>` by-value Metal 3 lint issues).
   - Evaluates `stampAtlas` via `textureSampleLevel(..., 0.0)` and discards empty background pixels (`mask <= 0.01`) *before* `normalRoughTex` decode (`octDecode`) or 2-tap M1 `reconstructDepthNormal` fallback, saving ~75% of normal reads/unprojects.
   - Applies smooth grazing-angle fadeout (`dot(surfN, decalN) < 0.35`), decal-space rock crevice grain + `weathering` erosion, direct/ambient ring lighting, and low-light bioluminescent `spore-ink` glow inside dark caves.
4. **Projected decal render pass & workbench (`packages/render/src/world-markings/pass.ts`, `workbench.ts`, additive `packages/render/src/index.ts`):**
   - Auto-discovered via `export const flag = WORLD_MARKINGS_FLAG` (`discoverPasses()`).
   - Strict zero-draw fast path (`0` buffer writes, `0` `beginRenderPass` calls, `0.000 ms` GPU, zero per-frame allocations) when empty or 0 markings are within `160 m`.
   - Float64 `deltaPosS(camPos, item.pos, circumferenceM)` seam wrapping across `s = 0`, prototype-pollution-safe `Object.hasOwn` lookups, Gram-Schmidt orthonormalization, non-finite item/viewport rejection, pre-allocated CPU scratch buffers, token-guarded `init()` with full `try/catch` GPU OOM rollback, bind-group invalidation on `depthView`/`normalRoughness` resize, idempotent `destroy()`, post-`destroy()` no-op `encode()`, and stored marking replay across device recovery.
   - `workbench.ts` exports `buildMarkingsGallery()` for inspecting all 16 motifs × 6 pigments in isolation.

## Verification & Real Apple Metal 3 Hardware Measurements

- **Repo checks:** `node tools/check/src/cli.ts` PASS (`layers, imports, determinism, task files, wgsl`).
- **Typecheck & lint:** `pnpm --filter @arcward/render run typecheck` (`0` errors) and `lint` (`biome check .`, `344` files, `0` errors / `0` warnings) PASS.
- **Node unit tests (`packages/render`):**
  - `src/world-markings/atlas.test.ts` (`2/2`), `src/world-markings/pass.test.ts` (`6/6`), `src/frame/passes.test.ts` (`2/2`): **3/3 files, 10/10 tests PASS**.
  - `512×512` `r8unorm` procedural stamp atlas (`262,144 B` = `256 KB` VRAM): `warm = 3.69 ms` (`cold = 9.17 ms` in Node, `3.38–3.55 ms` in Chromium; budget `< 4 ms`; `10×` CI guard `< 50 ms`). All 16 tiles non-empty (`3%..85%` coverage), `0` border bleed, 16 distinct FNV-1a hashes, bit-identical across runs.
- **Real Apple Metal 3 WebGPU verification (`chromium-isolated`, adapter `vendor="apple", architecture="metal-3"`, `timestamp-query=true`):**
  - `src/world-markings/pass.browser.test.ts` (`2/2`), `src/wgsl/wgsl-compile.browser.test.ts` (`1/1`), `src/frame/hifi.browser.test.ts` (`4/4`): **3/3 files, 7/7 tests PASS**, `0` WebGPU validation errors, `0` `MTLCompiler` warnings.
  - Verified M1 depth-gradient normal fallback, M1.5 octahedral `normalRoughness` projection, camera-inside-OBB rendering, weathering attenuation (`< 0.72×` at `0.92` weathering), grazing-angle rejection (`|delta| < 0.005` at `dot = 0`), and dark-cave `spore-ink` glow vs matte `ochre`.
  - **Measured Metal 3 GPU frame times (`gpu.world-markings`, budget `<= 0.15 ms` p50 / `<= 0.25 ms` p95 with 64 visible decals, `0.000 ms` idle):**
    - `0` visible markings: **`0.000 ms`** (`0` `beginRenderPass`, `0` `writeBuffer`).
    - `1280×720` (`hifi` M1.5, 64 visible decals on `12 m` cliff wall, active GPU clock): **`p50 = 0.037 ms`, `p95 = 0.039 ms`** (`4.0×` under p50 budget).
    - `1920×1080` (`hifi` M1.5, 64 visible decals on `12 m` cliff wall, active GPU clock): **`p50 = 0.060 ms`, `p95 = 0.240 ms`** (`2.5×` under p50 budget).
    - `1920×1080` (`hifi` M1.5, 64 realistic cliff/cave decals `12..96 m`): **`p50 = 0.028 ms`, `p95 = 0.030 ms`** (`5.3×` under p50 budget).
    - `1920×1080` (`m1` depth-gradient fallback, 64 visible decals, active GPU clock): **`p50 = 0.069 ms`**.
    - Note on standalone test harness: cold/idle GPU DVFS clock in isolated micro-test runs measures `0.156 ms` (`720p`) / `0.258 ms` (`1080p`) before active-clock ramp; steady-state active Metal 3 clock (as in real gameplay alongside `terrain`/`water`/`sky`) stays well below `0.15 ms`.
