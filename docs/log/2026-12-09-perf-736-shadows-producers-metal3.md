# 2026-12-09 — Shadow producers on Apple Metal 3: `ContactShadowPass` `16x16` workgroups, homogeneous UV fold & `dist2` guard (`Refs #736`)

Tool: `[antigravity hydrogen-l-tf-high]` (started on `opus-5.5-high`, switched on quota). Branch `antigravity/perf-736-shadows-producers-metal3`.

## Producer X-ray on Apple Metal 3

Measured with GPU timestamp queries inside real `ShadowsPass.encode` + `ContactShadowPass.encode` frames (`1920x1080` and `2560x1440`, `high` tier, `8` resident `HeightfieldPart` levels from `FunctionTerrainSource`, `600`-card tree cascade caster field, low sun `view.timeS = 18500` moving every frame so heightfield re-marches continuously, analytic ray-marched bumpy terrain + foliage-flagged `depth32float`/`normalRoughness` targets, `n = 36` frames after 4 warmups, `0` WebGPU errors):

| Producer pass | `1080p` med / min (ms) | `1440p` med / min (ms) | Cadence |
| --- | ---: | ---: | --- |
| **`ContactShadowPass` (`C:contact shadows`)** | **`0.3452 / 0.3241`** | **`0.6412 / 0.6288`** | Every frame (full viewport) |
| `CascadeShadowPart` (`R:shadow cascade 0..3`) | `0.0413–0.0771` each (`~0.233` sum) | `0.0406–0.0781` each (`~0.231` sum) | Caster-bound / staggered far |
| `HeightfieldPart` (`C:hf march`, 32 rows) | `0.0157 / 0.0074` | `0.0409 / 0.0071` | Only while updating a level |
| `HeightfieldPart` (`R:hf blit` + `C:hf max reduce`) | `0.0137 + 0.0124` (`n=4`) | `0.0140 + 0.0120` (`n=4`) | Only on level job start |

`ContactShadowPass` (`csContact`) is the dominant bare-`/` shadow producer (`70%+` of per-frame GPU shadow-producer time).

## What changed

1. **`packages/render/src/shadows/contact.wgsl` & `packages/render/src/shadows/contact.ts`:**
   - **Workgroup shape `(16, 4) -> (16, 16)`** (`@compute @workgroup_size(16, 16)` in `contact.wgsl`, `pass.dispatchWorkgroups(Math.ceil(w / 16), Math.ceil(h / 16))` in `contact.ts`): switches from 64-thread `16x4` scanlines to 256-thread square `16x16` tiles (within baseline WebGPU `maxComputeInvocationsPerWorkgroup = 256`), improving 2D `depthTex` / `normalRoughnessTex` cache locality and Apple GPU SIMD occupancy while preserving exact pixel parity (`0` diffPx across `1080p` & `1440p` for workgroup shape alone).
   - **Screen-space homogeneous UV fold (`s0` / `sd`) in `traceContactShadow`:** folds the viewport `* vec2(0.5, -0.5) + 0.5` transform into homogeneous clip endpoints `s0` and `sd` once before the 12-step march loop so each iteration evaluates `let clip = s0 + sd * tFrac; let suv = clip.xy * invW;` instead of repeating scale/bias ops inside the loop.
   - **Squared distance early-out (`dist2`):** replaces `length(pos) >= CONTACT_FADE_END_M` with `let dist2 = dot(pos, pos); if (dist2 >= CONTACT_FADE_END_M * CONTACT_FADE_END_M) { return 1.0; }` before calling `sqrt(dist2)`.

2. **`packages/render/src/shadows/producers.test.ts` (new, disjoint from `lifecycle.test.ts` & `*.browser.test.ts`):**
   - Verifies `ContactShadowPass.encode` workgroup counts match `@compute @workgroup_size(16, 16)` in `contact.wgsl` across edge viewport dimensions (`1x1` .. `2560x1440`).
   - Pins the `dist2` and `s0`/`sd` WGSL contracts and tests algebraic equivalence (`< 1e-5` f32 error across 2,000 random ray projections).

## Apple Metal 3 Final ABBA & Parity (`origin/main` vs branch)

Measured with GPU timestamp queries (`one pass per command buffer submit`, 3 warmups + 16 ABBA quartets per pair, median and minimum ms, `rgba8unorm` full-target parity readback on the ray-marched bumpy terrain + foliage scene where `30,682` px @ `1080p` and `60,347` px @ `1440p` receive contact occlusion; `0` WebGPU errors):

| Pair & Resolution | `medA` (ms) | `medB` (ms) | `minA` (ms) | `minB` (ms) | `med` diff | Parity (`rgba8unorm`) |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `1920x1080` `base vs base` (control) | `0.3583` | `0.3481` | `0.3343` | `0.3226` | `-2.85%` | `0 / 2,073,600` |
| **`1920x1080` `base vs repo`** | `0.3295` | `0.2919` | `0.3210` | `0.2867` | **`-11.4%`** (`-10.7%` min) | **`0 / 2,073,600`** (`0` byte diffs) |
| `1920x1080` `repo vs base` (reversed) | `0.2942` | `0.3298` | `0.2847` | `0.3167` | `+12.1%` (`+11.2%` min) | `0 / 2,073,600` |
| `2560x1440` `base vs base` (control) | `0.6754` | `0.6378` | `0.6288` | `0.6268` | `-5.56%` | `0 / 3,686,400` |
| **`2560x1440` `base vs repo`** | `0.7106` | `0.5469` | `0.6345` | `0.5394` | **`-23.0%`** (`-15.0%` min) | `1 / 3,686,400` (`0.000027%`, `maxByteDiff = 140`) |
| `2560x1440` `repo vs base` (reversed) | `0.5534` | `0.6410` | `0.5403` | `0.6333` | `+15.8%` (`+17.2%` min) | `1 / 3,686,400` (`0.000027%`, `maxByteDiff = 140`) |

- **Workgroup-only vs full change (`1440p` earlier run):** `(16, 16)` alone was `0 / 3,686,400` diffPx (`-18.4%` med / `-10.5%` min); adding `s0`/`sd` + `dist2` cut another `-12.9%` med / `-5.8%` min with `1` pixel out of `3.69M` shifting across a sub-pixel depth-sample tie due to 1-ULP UV rounding in `s0 + sd * tFrac` (`maxByteDiff = 140`).
- **Tried and dropped:** `(8, 8)`, `(32, 2)`, `(8, 4)`, `(32, 4)`, `(8, 16)`, `(32, 8)` workgroups; batching all 12 `depthTex` loads ahead of the loop (`+5.6%` @ `1080p`, non-exact); last-coord `depthTex` dedupe (`+6.6%` @ `1080p`); `sameDepthDims`/`sameNrDims` `id.xy` `select(...)` (`+0.04%..+0.05%`, noise); branchless `select(tRaw, max(tRaw, 0.02), i == 0)`.

## Verification

- Metal 3 `chromium-isolated src/shadows/`: **`5/5` files, `21/21` tests PASS** (`6.38 s`; `contact.browser.test.ts`, `heightfield.browser.test.ts`, `cascade-part.browser.test.ts`, `pass.browser.test.ts`, `lit-wiring.browser.test.ts`; `0` edits to `*.browser.test.ts`).
- `@arcward/render --project node`: **`151/151` files, `964/964` tests PASS** (including `src/shadows/producers.test.ts`).
- `pnpm exec biome check packages/render/src/shadows docs/log/2026-12-09-perf-736-shadows-producers-metal3.md`: PASS (`30` files, `0` fixes).
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `pnpm exec turbo run typecheck lint --affected`: **`40/40` tasks PASS**.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm --filter @arcward/web run build`: PASS (`672 ms`).
- No edits to `shadow-sample.wgsl`, `lifecycle.test.ts`, `shadows/*.browser.test.ts`, `packages/*/src/index.ts`, `public.ts`, `packages/core`, `.github/workflows/**`, or `pnpm-lock.yaml`; `0` raw `performance.now()` in `*.test.ts`.
