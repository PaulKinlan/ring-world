# Phase 3 `shader-f16` & Specialization Optimization: `ShadowsPass` / `ContactShadowPass` (`Refs #736, #2280`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`@render-trees`)
- **Branch:** `antigravity/perf-736-render-shadows-f16-phase3-metal3`
- **Owned Files Modified:**
  - `packages/render/src/shadows/contact.wgsl`
  - `packages/render/src/shadows/contact.ts`
  - `packages/render/src/shadows/contact-pass.ts`
  - `packages/render/src/shadows/producers.test.ts`
  - `docs/log/2026-12-09-perf-736-render-shadows-f16-phase3-metal3.md`

## Summary of Changes & Ablation Findings (Apple Metal 3)

### 1. Empirically Rejected Changes (Kept Unchanged)
- **`ContactShadowPass` workgroup size (`ablate-shadows-r1.mjs`):** `@workgroup_size(16, 16)` decisively outperformed `(8, 8)` (`+8.38%` slower on `1440p_hero_nr`, `+431.88%` slower on `no_nr`) and `(16, 8)` (`+6.32%` on `1440p_hero_nr`, `+121.57%` on `no_nr`). Kept `(16, 16)`.
- **`ContactShadowPass` normal/jitter `f16` (`ablate-shadows-r1.mjs`, `-r2.mjs`, `-r3.mjs`):**
  - Converting `octUnnormContact` / `normal` / `dot(rawN, sun)` to `f16` caused terminator-cull edge flips (`maxU8 = 179..255`).
  - Converting `jitter` (`contactIgn`) to `f16` shifted `tFrac` ray step boundaries (`maxU8 = 255`).
  - Adding an extra `if (tFrac > 0.85)` tail `smoothstep` check regressed dense raymarch (`+3.79%` in R2) due to divergence.
- **`HeightfieldPart` (`heightfield-march.wgsl`, `ablate-shadow-at-r1.mjs`):** `@workgroup_size(8, 8)` beat `(16, 8)` (`+9.78%` slower: `0.1685 -> 0.1850 ms`) and `(16, 4)` (`+10.33%` slower: `0.1645 -> 0.1815 ms`); metric elevation ceilings up to `30,000 m` require `f32`. Left unchanged.
- **`shadowAt` (`shadow-sample.wgsl`, `ablate-shadow-at-r1.mjs`):** `s1_preBias` was `-0.05%` (`0.0707 -> 0.0706 ms`) and `s2_fastRingPos` regressed `+0.93%` (`0.0715 -> 0.0722 ms`); also included by 9 consumer passes without uniform `f16` gating. Left unchanged.

### 2. Verified `ContactShadowPass` Wins Applied (`contact.wgsl`, `contact.ts`, `contact-pass.ts`)
1. **Conditional `shader-f16` attenuation (`buildContactShaderWgsl(useShaderF16)` in `contact.ts`, `hf` alias in `contact.wgsl`):**
   - Gates `enable f16;\nalias hf = f16;` strictly on `device.features?.has('shader-f16')`, preserving a pure `f32` fallback when unsupported.
   - Keeps depth unprojection, normal decode, terminator cull (`dot(rawN, sun) <= 0.0`), jitter (`contactIgn`), homogeneous ray steps (`s0`, `sd`, `clip`, `invW`, `suv`), and reversed-Z `diffMul` bias comparisons in `f32` — scoping `hf` (`f16`) strictly to `distFade`, `rayFade`, `edge`, `edgeFade`, `candidate`, `casterWeight`, `occ`, and final `1.0 - occ`.
2. **Non-blocking 4-slot specialization (`CS_HAS_NR`, `CS_SAME_DIMS` in `contact.wgsl`, `contact.ts`, `contact-pass.ts`):**
   - Frame 1 dispatches synchronously via prebuilt slot 2 (`CS_HAS_NR=true, CS_SAME_DIMS=false`), keeping `constructor(device)` resource/call counts unchanged and supporting mock devices without `createComputePipelineAsync`.
   - `ContactShadowPass.#selectPipeline` lazily specializes `(CS_HAS_NR, CS_SAME_DIMS)` via `createComputePipelineAsync` (`0` steady-state `encode()` allocations, retry on reject, `#destroyed` guard on late resolve).
   - `CS_HAS_NR=false` eliminates all `normalRoughnessTex` reads when `normalRoughnessView == null`; `CS_SAME_DIMS=true` (forwarded from `ContactShadowsRenderPass` only when `targets.internalWidth/Height`, `sceneDepthTexture`, and `normalRoughness` dimensions match `(w, h)`) skips initial UV division/clamp before early-outs, defers `uv` computation past sky/far/terminator culls, and reuses `coord` as `hitNrCoord` inside the 12-step loops (eliminating 4 live VGPRs across both loops).

## Final Measurements (`verify-shadows-final.mjs`, Apple Metal 3 & SwiftShader)

Split-CB 1-dispatch-per-pass clock-locked ABBA (`4 ABBA quads x 6 submits`, `selfCheck` noise floor `0.01%..-0.36% p10` / `-0.08%..-0.35% paired` in R6) comparing `origin/main` vs live `ContactShadowPass` (`hasF16: true`, `errors: []`):

| Scene | `origin/main` P10 -> New P10 | `origin/main` Med -> New Med | Paired Δ | `rgba8unorm` Parity (Pipe & Live Class) |
| --- | --- | --- | --- | --- |
| `1440p_hero` | `0.4447 -> 0.4367 ms` (`-1.79%`) | `0.4552 -> 0.4430 ms` (`-2.66%`) | **`-1.60%`** | `bitDiffs: 0`, `gt1U8: 0`, `maxU8: 0` |
| `1440p_dense` | `0.7420 -> 0.7353 ms` (`-0.90%`) | `0.8103 -> 0.8028 ms` (`-0.92%`) | **`-0.27%`** | `bitDiffs: 2358`, `gt1U8: 15`, `maxU8: 2` |
| `1080p_dense` | `0.3713 -> 0.3600 ms` (`-3.04%`) | `0.3849 -> 0.3712 ms` (`-3.57%`) | **`-2.20%`** | `bitDiffs: 2612`, `gt1U8: 17`, `maxU8: 2` |
| `1440p_no_nr` | `0.5438 -> 0.5198 ms` (`-4.42%`) | `0.5455 -> 0.5214 ms` (`-4.41%`) | **`-4.42%`** | `bitDiffs: 2183`, `gt1U8: 19`, `maxU8: 2` |
| `1440p_scaled_fallback` | `0.2664 -> 0.2627 ms` (`-1.39%`) | `0.2765 -> 0.2699 ms` (`-2.40%`) | **`-1.95%`** | `bitDiffs: 0`, `gt1U8: 0`, `maxU8: 0` |

- **SwiftShader pure `f32` fallback (`--swift`, `hasF16: false`):** `bitDiffs: 0`, `gt1U8: 0`, `maxU8: 0` across all 5/5 scenes (both pipeline and live `ContactShadowPass`).

## Verification Checks
- `pnpm exec biome check packages/render/src/shadows/ packages/render/src/contact-shadows/` — PASS (`31` files)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=1 src/shadows/` — PASS (`8/8` files, `75/75` tests)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --maxWorkers=1 src/shadows/` — PASS (`5/5` files, `21/21` tests on `apple metal-3`)
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/web build` — PASS
