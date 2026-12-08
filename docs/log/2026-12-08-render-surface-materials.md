# 2026-12-08 — render-surface-materials (#161)

Tool/model: Antigravity (`gemini-pro-next` / `auto`)
Issue: `#161` (`render-surface-materials`, M1.5 Wave 7)
PR: draft `#405` (`antigravity/render-surface-materials-161`, branched from `origin/main` `f90ccee` directly against `@arcward/core`, `@arcward/content`, and committed `assets/surfaces/`, zero local mirrors; held as **draft** until `#152` `render-hifi-integration` merges to `main`).

## Architecture (strictly inside `owns` + `docs/log/`)

- `packages/render/src/terrain/materials/manifest.ts`: stable 13-surface index table matching `assets/surfaces/manifest.json`, baked frame-0 flat fallback averages (`SURFACE_DEFAULTS`), manifest validator (`parseSurfaceManifest`), `QUALITY_TIERS`-driven tier/layer selectors (`surfaceTierForQuality` → `1k`/`2k`, `surfaceMaxLayersForQuality` → `2`/`4`), `selectSurfaceFormat` (`bc` vs `fallback`), and `SURFACES_FLAG = 'surfaces'` helper.
- `packages/render/src/terrain/materials/ktx2.ts`: zero-dependency Web-stream (`DecompressionStream('deflate')`) Khronos KTX 2.0 header validator and mip inflater for 2D `VK_FORMAT_BC5_UNORM_BLOCK` (`bc5-rg-unorm`, `KTX_SS_ZLIB = 3` and `KTX_SS_NONE = 0`).
- `packages/render/src/terrain/materials/provinces.ts`: colour-free surface layer mapping tinted from `@arcward/content` base materials + `provinceStyles` `paletteOffsets` (all 6 authored province styles plus generic fallback), prioritized per-province streaming order, and 432-byte `packSurfaceUniforms` matching `SurfaceMaterialUniforms`.
- `packages/render/src/terrain/materials/weights.ts`: pure deterministic TypeScript mirror of `surfaceTriplanarWeights`, `surfaceTriplanarFactor`, `surfaceLayerWeights` (top-2 renormalized on `laptop`, 4 on `hero`), continuous multiplicative height-based blending (`s_i = b_i * (1 + clamp(h_i, 0, 1))`, zero-weight slots remain strictly zero, outputs sum to 1), `computeDetailFade`, `computeSnowFactor`, and `evaluateStrataTint`.
- `packages/render/src/terrain/terrain-material.wgsl` + `materials/shader.ts`: single-include hybrid surface shader defaulting to collision-free **`@group(3)`** (alongside group 0 terrain pass, group 1 shadows `#156`, group 2 ambient `#158`; remappable to groups `0..3` via `terrainMaterialWgsl(group)`). Captures `dpdx`/`dpdy` once in uniform control flow and samples via `textureSampleGrad` throughout, dual-scale rotated anti-tiling blend (`1×` fine + `0.23×` rotated macro blended at `0.72` normal / `0.68` height-roughness across `8..42 m`, fading smoothly to manifest colour-free averages past `240 m` fine / `900 m` macro with zero texture fetches beyond), top-down planar on flats switching smoothly to Whiteout triplanar on steep cliffs (`cosStart = 0.78`, `cosEnd = 0.56`), warped horizontal sedimentary strata for banded provinces, per-layer progressive residency fallback (`layerStats[id].w`), and packed octahedral `normalRoughness` output.
- `packages/render/src/terrain/materials/library.ts`: synchronous `1×1` neutral fallback allocation on frame 0 with post-first-view async streaming (`startStreaming`) for BC5 KTX 2.0 (full mip chain, 4×4 physical block-aligned tail mip copy extents) or RGB8 PNG fallback (3D-renormalized normal mip chain + linear box-filtered height/roughness mip chain), bounded concurrency, active-province prioritization, generation-guarded quality tier switching, `abort()`, `destroy()`, and structured `obs.error` telemetry.
- `packages/render/src/terrain/materials/preview-shader.ts` & `tools/bench/gpu-checks/render-surface-materials.ts`: standalone full-screen ray-marched heightfield preview and headless-by-default Chromium WebGPU check serving the real committed `assets/surfaces/` 1K and 2K packs, measuring full 13-surface stream + decode + upload latency, and capturing `banded-reach`, `redwold`, and `blue-shelf` at `2 m`, `50 m`, and `1 km` (plus `banded-reach-2m-flat.png` with surfaces disabled).

## Issues caught & fixed during implementation

1. **Height-blend transition slope (`weights.ts` & `terrain-material.wgsl`):** initial `b_i + h_i * smoothstep(0, 0.06, b_i)` produced steep entry steps (`0.153` per `1/400` step) when a low-weight layer had `h = 1.0`. Replaced with multiplicative `b_i * (1 + clamp(h_i, 0, 1))`, keeping `50/50` rock-through-sand transitions crisp while staying Lipschitz-continuous and cheaper in WGSL.
2. **Round-1 visual inspection fixes (Apple Metal 3):**
   - `preview-shader.ts`: the initial 88-step ray-march topped out at `~320 m`, leaving all three `*-1km.png` frames as empty sky; updated to 104 steps with altitude-scaled `startT` (`> 2,800 m` reach).
   - `preview-shader.ts` & `render-surface-materials.ts`: lowered diffuse multiplier (`2.15 → 1.05`), switched `sunDir` to `[-0.66, 0.52, 0.54]` so the `+s` bluff face is front-lit rather than back-shadowed, and supplied province-matched M1 base albedos.
   - `terrain-material.wgsl`: raised mid-distance rotated macro blend (`0.52 / 0.48 → 0.72 / 0.68`) to eliminate the faint flat-sand repeat visible in round-1 `banded-reach-50m.png`.
3. **Round-2 visual inspection fix:** `preview-shader.ts` used `right = normalize(vec3(-sy, cy, 0.0))` in right-handed Z-up space, inverting `up = cross(right, fwd)` so `50 m` and `1 km` sky appeared along the bottom edge. Flipped to `right = normalize(vec3(sy, -cy, 0.0))` and re-captured upright PNGs in round 3.

## Verification

### CPU / Node checks
- `pnpm exec biome check packages/render/src/terrain/materials/ tools/bench/gpu-checks/render-surface-materials.ts` — PASS (`11` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/render typecheck` — PASS.
- `pnpm --filter @arcward/tool-bench typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run src/terrain/materials.test.ts src/terrain/materials/materials.test.ts` — PASS (`14/14`: `5/5` + `9/9`, including decoding real committed ZLIB-supercompressed `assets/surfaces/1k/bc/rock-layered.normal.ktx2` (`1024×1024`, 11 mips) and `1k/bc/rock-layered.hr.ktx2` (`512×512`, 10 mips) via Web `DecompressionStream('deflate')`).
- `pnpm --filter @arcward/tool-bench exec vitest run src/discover.test.ts` — PASS (`3/3`).
- Linux CI `PR checks` (`c2d8ce8`, `run 48080662006`) — first-shot **PASS** (`1m35s`).

### Standalone real-GPU check (Apple Metal 3, silent headless Chromium, round 3 upright)
Adapter: `apple · metal-3` (`headless: true`, `bcSupported: true`, `timestamps: true`).
- `pnpm --filter @arcward/render exec vitest run src/terrain/materials/materials.browser.test.ts` — **PASS (`2/2` tests, `357 ms`, `0` errors)**: WGSL compile + GPU-vs-TS compute parity across 4 rows (`surfaceTriplanarWeights`, `surfaceTriplanarFactor`, `surfaceLayerWeights` for 2 & 4 layers, `surfaceHeightBlend`, `surfaceStrataTint`, `surfaceSnowFactor`), synchronous frame-0 flat fallback → streamed 13-surface fallback upload with full generated mip chains, distinct renders across `banded-reach`, `redwold`, and `blue-shelf`, near-vs-far gradient attenuation, and identical baseline output with surfaces disabled.
- `node tools/bench/gpu-checks/render-surface-materials.ts --headless` — **exit 0, `errors: []`**, streaming all 13 **real committed `bc5-rg-unorm` KTX 2.0** surfaces from `assets/surfaces/` (artifacts committed in `docs/log/gpu/2026-12-08-render-surface-materials/`):
  - `1k` (`low` / `laptop`, 2 blend layers, 9.63 MB): **13/13 loaded in `88.7 ms`** (`failed: []`). Standalone 104-step ray-march preview (`1280×720`, `samples: 30`): `p50 = 1.657 ms`, `p95 = 2.154 ms`.
  - `2k` (`high` / `hero`, 4 blend layers, 37.77 MB): **13/13 loaded in `263.0 ms`** (`failed: []`). Standalone 104-step ray-march preview (`1280×720`, `samples: 30`): `p50 = 1.890 ms`, `p95 = 2.393 ms`.
  - *(Note: those GPU timings measure the standalone 104-step ray-marched preview shader at `1280×720`, **not** the integrated CDLOD terrain pass budget.)*
- Visual inspection of all 10 committed upright PNGs (`docs/log/gpu/2026-12-08-render-surface-materials/`):
  - `banded-reach-2m-flat.png` vs `banded-reach-2m.png` / `50m.png` / `1km.png`: flat solid sandstone baseline versus real 2K wind-rippled sand micro-relief at `2 m`, clean apron-to-cliff transition into triplanar sedimentary-banded layered terracotta rock at `50 m` (zero stretching, zero visible flat-sand tiling after raising rotated macro blend to `0.72/0.68`), and smooth untiled rose-ochre terraced ridge at `1 km`.
  - `redwold-2m.png` / `50m.png` / `1km.png`: rich burnt-russet cushion moss (`Moss002`) with smooth perspective falloff at `2 m`, moss transitioning cleanly onto cracked grey-brown bedrock cliff face with zero strata bands at `50 m`, and untiled russet flats with paler rock risers across the synthetic heightfield's 38 m terrace ledges at `1 km`.
  - `blue-shelf-2m.png` / `50m.png` / `1km.png`: crisp fractured glacier ice facets (`Ice003`) at `2 m`, frosted ice apron transitioning cleanly onto weathered slate-blue smooth cliff rock at `50 m`, and calm icy pale alpine blue hills fading smoothly into mist at `1 km`.
  - *(Synthetic heightfield note: the wavy foreground escarpment ribbon and regular contour risers shared across all three `*-1km.png` frames come from `previewHeight`'s sine bluff and 38 m `mesaStep` test geometry, not texture tiling.)*

## Still waiting on (`needs-gpu-check`)
- Adding the single-include wiring of `terrain-material.wgsl` at `@group(3)` (gated on `?flags=surfaces`) inside `terrain.wgsl` / `terrain/pass.ts` (outside `#161`'s `owns`, cleanly deferred to the post-Wave-6 bind-group wiring follow-up), and running the integrated real-GPU terrain pass budget check (`laptop 1.8 ms`, `hero 2.2 ms` on `ref-first-light` and `ref-high-day`).

## Round 2 (post-`#152` merge + Copilot review fixes)

Merged `origin/main` `f17123d` (incl. `#152` `render-hifi-integration` `9f7eec7`) cleanly with zero conflicts at `ef29bbd`, then addressed all 6 valid Copilot review threads from `16:04:11Z`:
1. `ktx2.ts` (`PRRT_kwDOWKvz287BSRyO`): attached an upfront no-op `.catch(() => {})` on `writePromise` while retaining `await writePromise` so malformed zlib payloads rejecting `reader.read()` never emit unhandled rejections.
2. `ktx2.ts` (`PRRT_kwDOWKvz287BSRzW`): validated `slice.byteLength === desc.uncompressedByteLength` on the `KTX_SS_NONE` path before returning mip data.
3. `provinces.ts` (`PRRT_kwDOWKvz287BSR0N`): kept `PROVINCE_CACHE` strictly for string id lookups and always built fresh via `buildProvinceSurfaceSet(styleOrId)` when callers supply an explicit `ProvinceStyleData` object so overrides (`paletteOffsets`, etc.) take effect without poisoning the cache.
4. `terrain-material.wgsl` (`PRRT_kwDOWKvz287BSR0w`): added `surfaceUnrotateNormalRg` applying the exact transpose `(0.8, 0.6; -0.6, 0.8)` of `surfaceRotateUv`'s orthonormal rotation to decoded macro normal XY before blending with the fine normal.
5. `terrain-material.wgsl` (`PRRT_kwDOWKvz287BSR1L`): tapered the fine-to-macro mix with `fineWeight = surfaceSmooth(0.005, 0.25, fineFade)` (`mix(1.0, macroBlend * 0.72 / 0.68, fineWeight)`) so fine detail hits exact `0` right at the `useFine` cutoff (`fineFade == 0.005`) while retaining the `0.72 / 0.68` anti-tiling ratio whenever `fineFade >= 0.25`.
6. `terrain-material.wgsl` (`PRRT_kwDOWKvz287BSR1u`): moved `snowMask` calculation before base-layer sampling, skipped base sampling/blending altogether when `snowMask >= 0.995` (sampling snow alone), and capped combined `{s0..s3, snow}` active texture fetches strictly to `<= 2` (laptop) / `<= 4` (hero) by replacing the weakest active base slot's fetch only when `snowMask` exceeds it.

Added Node regression tests in `packages/render/src/terrain/materials/materials.test.ts` for malformed zlib (zero `unhandledRejection`), mismatched `KTX_SS_NONE` length, and explicit `ProvinceStyleData` override resolution.

### Round 2 verification
- `pnpm exec biome check packages/render/src/terrain/materials/ tools/bench/gpu-checks/render-surface-materials.ts` — PASS (`11` files, `0` errors, `0` warnings).
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/tool-bench typecheck` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run src/terrain/materials.test.ts src/terrain/materials/materials.test.ts` — PASS (**16/16**, `286 ms`).
- `pnpm --filter @arcward/tool-bench exec vitest run src/discover.test.ts` — PASS (**3/3**, `113 ms`).
- `pnpm --filter @arcward/render exec vitest run src/terrain/materials/materials.browser.test.ts` (headless Chromium, `apple · metal-3`) — PASS (**2/2**, `324 ms`, `0` errors).
