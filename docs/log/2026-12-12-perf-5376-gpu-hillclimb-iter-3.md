# 2026-12-12 — Track B GPU Auto-Research Hill-Climb Iteration #3 (`shadows/**` — Audited & Reverted)

- **Issues:** `Refs #5376`, `Refs #4722`
- **Branch:** `antigravity/perf-5376-gpu-hillclimb-iter-3`
- **Scope Audited:** `packages/render/src/shadows/**`
- **Final Code Disposition:** **Reverted all `shadows/**` shader/uniform changes (`0` production code changes retained); log-only record.** After `#736` and `#4722`, `packages/render/src/shadows/**` is already at the Apple Metal 3 Pareto frontier — all 3 candidate hypotheses tested via Design 64 paired `ABBAABBA` (32 total hardware runs across `macbook-great-bare-high-fixed`, `macbook-coastal-high-fixed`, and `macbook-into-the-ground-high-fixed`, DVFS-normalized via `gpu.resolve`) failed the `>= 2%` + non-overlapping IQR gate and were honestly reverted.

## Pass Selection Audit (Off-GPU)

| Candidate Package Scope | Baseline Profile / Opportunity | Decision |
| --- | --- | --- |
| `packages/render/src/prepass/**` | Thin `299`-line prepass wrapper (`~0.3 ms`); most mesh passes draw directly | Skip |
| `packages/render/src/clouds/**` | `pass.ts` at frozen `3448/3448` god-file cap; already optimized in `#5293` (`~0.25-0.36 ms`) | Skip |
| **`packages/render/src/shadows/**`** | `shadow-sample.wgsl` (`shadowAt`/`shadowAtFar`) runs across every Retina pixel of `gpu.terrain`, `gpu.trees`, `gpu.groundcover`, alongside `gpu.shadows` (`0.12-0.18 ms`) & `gpu.contact-shadows` (`0.03-0.22 ms`). | **Selected & Tested** |

## Hypotheses Tested & Metal 3 `ABBAABBA` Measurements (All Reverted)

All hardware benchmarks ran headless on **Apple M3 Max (`apple · metal-3`, `disable_timestamp_query_quantization`, `2429x1518` fixed scale `0.84`)** via `tools/bench` interleaved `ABBAABBA` schedule against clean `origin/main` (`/tmp/arcward-baseline-shadows-5376`), DVFS-normalized against `gpu.resolve`.

### H1 + H2 — CPU Precomputed `cascadeNormalBias` + Empty-Cascade `-1` Skip + `hfInvHalf` + `hfMeta` + Div-Free `tan(theta/2)` + `sh_f` Blend (`8` runs, `2.5 s/scene`)
- **Changes tested:** Expanded `ShadowUniforms` `112 -> 128` floats (`512` B); precomputed `cascadeNormalBias[c]` (`0.65 * frame.texelM[c]`, `-1` for empty cascades), `hfInvHalf` (`1 / hfHalfM(i)`), and `hfMeta.x` (`0.5 + 0.5 / HF_TEXELS`); replaced `tan(theta/2)` second division in `shadowRingPos` with `0.5 * x * u * (1 - u2*(0.25 - 0.125*u2))`; kept zero-init fallbacks in WGSL; used `.xyz`/`.xy` affine projections.
- **Correctness / Visual Parity:** `src/shadows/` Node `11/11` (`137/137`), Chromium `5/5` (`23/23`), `@arcward/tool-bench visual/visual.test.ts` **`17/17` PASS** (`ref-first-light: 0.00%`, `ref-from-the-ridge: 0.00%`, `ref-into-the-ground: 0.33%`, `ref-high-day: 1.02%`, `ref-into-the-star: 0.00%`, `ref-long-dusk: 0.01%`, `ref-under-the-plate: 2.15%`).
- **Measured Metal 3 `ABBAABBA` (`gpu.terrain` raw & `/ gpu.resolve`):**
  - `macbook-great-bare-high-fixed`: raw `2.479 -> 2.673 ms` (`+7.80%`), norm `2.279 -> 2.229` (`-2.21%`, IQRs overlap) -> **`revert-regression`** (`gpu.frame` norm `-1.51%`).
  - `macbook-coastal-high-fixed`: raw `3.591 -> 4.159 ms` (`+15.80%`), norm `3.862 -> 3.829` (`-0.85%`, IQRs overlap) -> **`revert-regression`** (`gpu.shadows` `0.178 -> 0.216 ms`, `gpu.contact-shadows` `0.216 -> 0.218 ms`, `gpu.frame` norm `-1.01%`).
  - `macbook-into-the-ground-high-fixed`: raw `3.683 -> 3.212 ms` (`-12.81%`), norm `4.959 -> 4.786` (`-3.48%`, `cand Q3=4.8118 >= base Q1=4.7918`, IQRs overlap) -> **`revert-neutral`** (`gpu.frame` norm `-2.16%`).
- **Diagnosis:** Keeping `<= 0.0` WGSL fallback branches and runtime indirect constant indexing `shadowU.hfInvHalf[level >> 2][level & 3]` added constant-load/VGPR live range that offset most division savings.

### H1c — Eliminate `hfInvHalf` Indirect Indexing & Live Fallback Branches (`8` runs, `2.5 s/scene`)
- **Changes tested:** Dropped `hfInvHalf` (restored scalar `/ lv.z`), initialized `hfMeta.x` in `ShadowResources` constructor (shrunk `ShadowUniforms` to `120` floats / `480` B), removed `if (biasM <= 0.0) { dot(r0,r0); inverseSqrt }` fallback and redundant `cascadeFar[count-1]` / `i >= count` branches in `shadowCascadesAt` & `shadowCascadesFarAt`.
- **Correctness:** `src/shadows/` Node `9/9` (`98/98`), Chromium `5/5` (`23/23`) PASS.
- **Measured Metal 3 `ABBAABBA` (`gpu.terrain` raw & `/ gpu.resolve`):**
  - `macbook-great-bare-high-fixed`: raw `2.123 -> 2.271 ms` (`+6.95%`), norm `2.339 -> 2.254` (`-3.65%`, IQRs overlap) -> **`revert-regression`** (`gpu.frame` norm `-2.42%`).
  - `macbook-coastal-high-fixed`: raw `3.357 -> 3.762 ms` (`+12.05%`), norm `3.822 -> 3.755` (`-1.77%`, `< 2%` threshold) -> **`revert-regression`** (`gpu.shadows` norm `-8.57%`, `gpu.frame` norm `+0.45%`).
  - `macbook-into-the-ground-high-fixed`: raw `3.992 -> 3.361 ms` (`-15.80%`), norm `4.928 -> 4.876` (`-1.07%`, `< 2%` threshold) -> **`revert-neutral`** (`gpu.shadows` `0.121 -> 0.115 ms` norm `-3.42%`, `gpu.frame` norm `+0.17%`).
- **Diagnosis:** Texture fetch latency (`shadowHf`, `shadowCascadeMap` `4x textureGatherCompare`, `shadowCloud`, `shadowContact`) dominates `shadowAt`; ALU reductions in `shadow-sample.wgsl` only yield ~`1–3%` on `gpu.terrain`, below DVFS noise and Design 64's `>= 2%` + non-overlapping IQR bar.

### H1c + H3 — `s.r >= 0.999` Heightfield Skip + `contact.wgsl` Coord Reuse & `farDist >= 28 m` 6-Step March (`16` runs `ABBAABBAABBAABBA`, `2.0 s/scene`)
- **Changes tested:** Early return `1.0` in `shadowHfSampleLevel` when `s.r >= 0.999` (skipping `(ringPosZ - s.g) / span` division + smoothstep); reused `coord` for `nrCoord` when `nrDims == depthDims` in `contact.wgsl`; trimmed `28..45 m` contact-shadow march from `8 -> 6` steps.
- **Correctness:** `src/shadows/` Node `9/9` (`98/98`), Chromium `5/5` (`23/23`) PASS.
- **Measured Metal 3 `ABBAABBAABBAABBA` (`8` baseline vs `8` candidate runs):**
  - `macbook-great-bare-high-fixed`: raw `2.511 -> 2.306 ms` (`-8.17%`), norm `2.178 -> 2.294` (**`+5.31%` regression**) -> **`revert-neutral`** (`gpu.frame` norm `+3.16%`).
  - `macbook-coastal-high-fixed`: raw `2.976 -> 3.396 ms` (`+14.12%`), norm `3.890 -> 3.884` (`-0.15%`) -> **`revert-regression`** (`gpu.contact-shadows` `0.209 -> 0.227 ms` norm `-0.77%`, `gpu.shadows` `0.153 -> 0.164 ms`, `gpu.frame` norm `+2.17%`).
  - `macbook-into-the-ground-high-fixed`: raw `4.098 -> 3.947 ms` (`-3.68%`), norm `4.879 -> 4.898` (`+0.39%`) -> **`revert-neutral`** (`gpu.frame` norm `-0.13%`).
- **Diagnosis:** Branching on texture-sampled `s.r >= 0.999` hurt Metal 3 warp/ALU efficiency (`+5.31%` norm on `great-bare-high`), and `28..45 m` contact-shadow rays were already masked/terminated early (`0.21-0.23 ms` total pass budget).

## Conclusion & Recommendation

All changes under `packages/render/src/shadows/**` were cleanly reverted to `origin/main` so zero neutral/regressive code lands. After `#736` and `#4722`, `shadows/**` is already saturated on Apple Metal 3; future Track B GPU gains should focus on higher-ceiling passes (`terrain/` toroidal clipmap `T6`, `ambient/`, `reflections/`, `trees/` subgroup compaction) rather than micro-ALU edits to `shadow-sample.wgsl` or `contact.wgsl`.

## Verification (Final State)
- `git diff origin/main -- packages/render/src/shadows/`: empty (`0` changes to production/test code).
- `pnpm install --frozen-lockfile --prefer-offline && ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`: pending final clean log commit below.
