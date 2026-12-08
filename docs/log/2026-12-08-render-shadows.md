# 2026-12-08: render-shadows (#156, Antigravity, Fable 5.2 High)

Task: `render-shadows` (#156, `docs/tasks/render-shadows.md`): terrain self-shadowing
from the height field, cascaded shadow maps, and the `shadowAt` include.

Branch: `antigravity/render-shadows-156`.

## Started

Claimed #156 and opened the draft pull request. Its dependencies are not on `main` yet:
`contract-render-hifi` (#151, PR #334, waiting to be merged) and
`render-hifi-integration` (#152, unclaimed). Until they land this work uses a small
local mirror of the #151 contract inside `packages/render/src/shadows/`, and the pull
request stays a draft.

## Completed implementation (`light` + helper `shadow-cascades`, `hydrogen-l-tf-xhigh`)

1. **Contract swap (`ae35d65`):** Switched onto landed `@arcward/core` contracts (`#151`), removed the temporary local mirror, and wired cascade shadows, cascade blending, and cloud shadow modulation.
2. **Height-field terrain shadows (`heightfield-math.ts`, `heightfield-blit.wgsl`, `heightfield-march.wgsl`, `heightfield.ts`, `function-source.ts`, `terrain-source.ts`, `5ef2180`):**
   - 6-level (`laptop`) / 8-level (`hero`) texel-snapped ring-offset stack marching 96 steps towards the star over resident terrain tiles (`TileCacheTerrainSource` or analytic `FunctionTerrainSource`), storing `[full, far]` visibility.
3. **Cascaded shadow maps & caster registry (`cascades.ts`, `casters.ts`, `cascade-part.ts`):**
   - 2 cascades x `1024^2` (`laptop`, `400 m`) / 4 cascades x `2048^2` (`hero`, `1200 m`), texel-snapped light spheres (`CASTER_REACH_M = 1000 m`), `registerShadowCaster` / `SHADOW_CASTER_WGSL` / `SHADOW_DEPTH_STENCIL` (`depth32float`, `'less'`).
   - Tuned bias to `SHADOW_DEPTH_BIAS_SLOPE_SCALE = 1.6` + `0.65 * texelM` receiver normal offset in `shadow-sample.wgsl` after inspecting `60°`/`30°`/`12°`/`4°` workbench captures: removes low-angle peter-panning on `0.45 m`, `0.85 m`, gate pillars, and `125 m` towers without grazing-face acne at `60°` or `12°`.
4. **Screen-space contact shadows (`contact-math.ts`, `contact.wgsl`, `contact.ts`, `0e58918`, `6124512`):**
   - Hero-only (`QUALITY_TIERS[level].contactShadows`) compute ray march over reversed-Z `depth32float`, faded across `30..45 m`. Switched `CONTACT_SHADOW_FORMAT` from `r8unorm` to `rgba8unorm` so `STORAGE_BINDING` succeeds on core WebGPU adapters without `texture-formats-tier1`.
5. **Composition & `#152` compatibility (`pass.ts`, `resources.ts`, `shadow-at.ts`, `shadow-at.wgsl`, `shadow-sample.wgsl`):**
   - `ShadowsPass` (`?flags=render-shadows`, `PASS_ORDER.shadows = 50`).
   - Reserved `@group(1)` for `ShadowResources.for(device)` (`shadowAtWgsl(1)` emits `shadow-sample.wgsl`). Kept `shadow-at.wgsl` as the zero-binding neutral stub matching `#152` (`PR #368`) so existing passes compile cleanly until `#152` + `#156` wire `@group(1)` in lit shaders.
6. **Workbench & GPU check (`packages/render/workbench/shadows.html`, `src/shadows/workbench.ts`, `tools/bench/gpu-checks/render-shadows.ts`, `c0be7e8`):**
   - Analytic `FunctionTerrainSource` terrain + 13 boxes spanning cascade boundaries, `shadowAtWgsl(1)` lit pass, star elevation/azimuth sliders, sweep/walk modes, and `hf-level` / `cascade` / `shadow` overlays.

## Verification

- **Tests (post-`#152` merge, `apple metal-3` + Node):**
  - `src/shadows/` (`9/9` files, `67/67` tests PASS) + `src/frame/hifi.browser.test.ts` (`3/3` PASS) -> `10/10` files, `70/70` tests PASS (`4.58 s`, `0` GPU validation errors):
    - Node (`5/5` files, `51/51` tests): `casters.test.ts` (7), `contact-math.test.ts` (4), `terrain-source.test.ts` (4), `cascades.test.ts` (20, `computeCascades` `0.750 us/call`), `heightfield-math.test.ts` (16).
    - Browser WebGPU (`4/4` files, `16/16` tests on `apple metal-3`, `0` GPU validation errors): `contact.browser.test.ts` (1), `pass.browser.test.ts` (2), `cascade-part.browser.test.ts` (8), `heightfield.browser.test.ts` (5).
  - Full `@arcward/render` Node (`36/36` files, `196/196` PASS, `6.76 s`), `@arcward/tool-bench` (`5/5` files, `18/18` PASS, `925 ms`), `@arcward/render` + `@arcward/tool-bench` `tsc --noEmit`, `biome check` (`27` files), `node tools/check/src/cli.ts`: PASS.
- **Real-GPU check (`pnpm bench --headless --gpu-check render-shadows`, synthetic workbench scene, `apple metal-3`, `0` errors):**
  - See [GPU check report](gpu/2026-12-08-render-shadows.md) and captures under `docs/log/gpu/2026-12-08-render-shadows/`.
  - `laptop` (`1920x1080`, `low`, budget `0.6 ms` p95): walk `0.209 ms` p50 / `0.236 ms` p95 (**PASS**); continuous-HF sweep `0.418 ms` p50 / `0.786 ms` p95 (`gpu.tonemap` `0.982 / 0.982 ms`).
  - `hero` (`2560x1440`, `high`, budget `1.2 ms` p95): walk `1.345 ms` p50 / `1.942 ms` p95; sweep `1.657 ms` p50 / `2.357 ms` p95 (measured at 60 Hz under Metal 3 DVFS where baseline `gpu.tonemap` is `1.852 / 2.046 ms`).
  - Visually inspected `60°`, `30°`, `12°` (laptop & hero), `4°`, `debug-hf-levels-12deg`, and `debug-cascades-12deg`: zero acne, grounded contact, smooth HF level & cascade transitions.

## Upstream integration (`#152` + `#85` + `#309` + `#361`)

- Merged `origin/main` (`f17123d`, including `#152` `render-hifi-integration` `9f7eec7`, `#85` `render-trees` `4f76658`, `#309` `TerrainTileSource` `c1f8578`, and `#361` `atmosphere-hifi` `f17123d`).
- Kept `packages/render/src/shadows/shadow-at.wgsl` as the neutral 0-binding fallback stub so lit passes continue compiling until the follow-up bind-group wiring PR connects `ShadowResources` / `ContactShadowPass` across `terrain`, `trees`, and `groundcover`.
- Added `TerrainTileSourceAdapter` (`packages/render/src/shadows/terrain-source.ts`) + `HeightfieldPart.terrainSource` (`heightfield.ts`), and wired `ShadowsPass.encode(ctx)` (`pass.ts`) to auto-attach `TerrainPass.terrainTileSource` from `HifiFrameContext.passes` when no explicit source is set.
- Retains `needs-gpu-check` for the post-wiring `ref-first-light` / `great-forest-walk` measurement once lit passes bind `shadowAtWgsl` and `ContactShadowPass`.

## Round-2 review fixes (`light`, `hydrogen-l-tf-xhigh`)

- Merged green `origin/main` (`683b79f`, post-`#482`) and resolved all 5 Copilot threads:
  1. **Tile-layer eviction snapshot (`heightfield.ts`):** Submit `#blitPass` immediately on its own command buffer in `#startJob` (at order 50) before `TerrainPass` runs streaming/evictions later in the frame (`order 150/200`) and executes `queue.writeTexture` ahead of the frame command buffer. Added WebGPU regression in `heightfield.browser.test.ts`.
  2. **Height-aware heightfield occlusion (`layout.ts`, `resources.ts`, `heightfield.ts`, `heightfield-march.wgsl`, `heightfield-math.ts`, `shadow-sample.wgsl`):** Switched `HF_SHADOW_FORMAT` to `rgba16float` storing `(vis.full, zDark, zClear, vis.far)` plus internal `#farShadows` propagation so `shadowHeightfieldAt` recovers cancellation-free receiver height via `shadowRingPos` (`h = camH + Z - X * tan(theta / 2)`) and leaves canopies/structures above an occluder's shadow ceiling lit while ground points stay shadowed. Verified with unit + WebGPU regression tests (`heightfield-math.test.ts`, `heightfield.browser.test.ts`).
  3. **Single contact-shadow distance fade (`shadow-sample.wgsl`):** Removed the redundant `smoothstep(contactInfo.y, fadeEnd, dist)` blend in `shadowContactAt` since `contact.wgsl` already applies the `30-45 m` fade into `.r`; added a `37.5 m` WebGPU assertion in `contact.browser.test.ts`.
  4. **Real periodic HF updates during walk (`workbench.ts`, `tools/bench/gpu-checks/render-shadows.ts`):** Widened `walk` to `sin(0.65 * t) * 72 m` along `s` so level 0 crosses its `48 m` recenter threshold during the 6 s bench window, and verified `hfUpdates > 0` (`2 HF updates` observed per tier).
  5. **Nonzero exit status on errors (`tools/bench/gpu-checks/render-shadows.ts`):** Check workbench `errors`/`fatal` across screenshot/video pages too and set `process.exitCode = 1` when `allErrors.length > 0`.
- Re-verified (`apple metal-3` + Node, `0` errors):
  - `src/shadows/` (`9/9`, `69/69`) + `hifi.browser.test.ts` (`3/3`) -> **`10/10` files, `72/72` PASS (`4.03 s`)**; full `@arcward/render` `--project node` **`36/36` (`198/198`, `2.45 s`)**; `@arcward/tool-bench` **`5/5` (`18/18`)**; `tsc --noEmit`, `biome check`, `tools/check`: PASS.
  - `node tools/bench/gpu-checks/render-shadows.ts --headless`: `laptop` walk (`+2 HF updates`) `0.208 / 0.426 ms` (`PASS`), `laptop` sweep `0.451 / 0.509 ms` (`PASS`), `hero` walk (`+2 HF updates`) `1.375 / 1.504 ms` (`tonemap 1.940 / 2.025 ms`), `0` errors.
