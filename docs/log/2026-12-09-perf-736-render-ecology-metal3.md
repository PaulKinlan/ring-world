# 2026-12-09 — `EcologyPass` Apple Metal 3 Hardware Audit (0.012–0.019 ms, no code change) (`Refs #736`)

- **Tool / Model:** Antigravity (`hydrogen-l-tf-high`)
- **Branch:** `antigravity/perf-736-render-ecology-metal3`
- **Scope:** Audit log only (`docs/log/2026-12-09-perf-736-render-ecology-metal3.md`); zero code or test edits (`#2132` defensive guards already landed on `main`).

## Summary

Profiled `EcologyPass` (`packages/render/src/ecology/{ecology.wgsl,pass.ts,types.ts}`) on real Apple M4 Pro Metal 3 (`--headless` Chromium, 1-pass-per-submit WebGPU timestamp queries + `rgba16float` readback) across `1080p` and `1440p` laptop (`72` instances) and hero (`128` instances) scenarios.

`EcologyPass` already runs in **`0.0119–0.0185 ms` (`12–19 us`, p50; `0.0113–0.0178 ms` min)** even standalone — less than **6%** of the `0.35 ms` frame budget — and in full frames it coalesces directly into `sharedColorPass` (`pass.ts:344-356`, `lastCoalesced = true`). Replacing the entire fragment shader (`FS_CONST`: `return vec4<f32>(0.0);`) only trimmed **`0.0011–0.0025 ms` (`1.1–2.5 us`)**, confirming >85% of the isolated timing is fixed WebGPU pass/draw overhead while WGSL variants (`FLAT_COLOR`, `FS_DISCARD`) sit inside the `±1–2 us` (`BASE2` `-10.3%..+4.3%`) timer noise floor (`FS_DISCARD` slightly slower by up to `+13.2%`). Per `#5450` ("apply only verified zero-visual-regression Metal 3 wins"), no WGSL or TypeScript changes are shipped.

## Already-Optimal Architecture Observed

- **Vertex culling (`ecology.wgsl:67-163`):** Early-exits inactive gains (`gain <= 0.002`), degenerated `depthDims <= 0`, behind-camera (`fwdDist < 0.45`), faded (`envFade <= 0.002`), off-screen (`|centerNdc| > 1.25`), and reversed-Z occluded (`centerNdc.z < depthTex`) instances before corner expansion.
- **Fragment shader (`ecology.wgsl:223-247`):** Uses pure polynomial `(1 - r^2)^4 / ^5 / ^14` falloff without `exp()` or `pow(0, y)` UB, and returns `vec4<f32>(0.0)` cleanly into `(one, one)` additive blending without breaking TBDR with `discard`.
- **CPU & lifecycle (`pass.ts`):** Preallocated `#uniforms`, `#lightSample`, `#wrap`, `#blend`, and `#passDesc` (zero per-frame allocations), early skip on dormant/vacuum/altitude/zero-viewport frames, shared color pass coalescing, and `#2132` defensive guards already merged.

## Measurements (Apple M4 Pro, Paired ABBA, `gpuErrs = 0`, `pageErrs = 0`)

| Scene (`1080p`/`1440p`) | Instances | `BASE` p50 (min) | `BASE2` ctrl | `FS_CONST` (empty FS) | `FLAT_COLOR` (`@interpolate(flat)`) | `FS_DISCARD` (`discard;`) | Lit px (`rgba16float`) | Parity (`BASE2` / `FLAT` / `DISCARD`) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `bloom_low_1080p` | `72` | `0.0174 ms` (`0.0166`) | `+0.5%` | `-14.6%` (`0.0149`) | `-2.4%` (`0.0170`) | `+13.2%` (`0.0197`) | `403 / 518,400` | `bitDiffs = 0` (`maxAbs = 0`) |
| `bloom_high_1080p` | `128` | `0.0177 ms` (`0.0130`) | `-10.3%` | `-12.7%` (`0.0155`) | `-14.8%` (`0.0151`) | `-4.2%` (`0.0170`) | `494 / 518,400` | `bitDiffs = 0` (`maxAbs = 0`) |
| `bloom_low_1440p` | `72` | `0.0119 ms` (`0.0114`) | `+4.2%` | `-11.5%` (`0.0105`) | `-1.4%` (`0.0117`) | `-1.4%` (`0.0117`) | `706 / 921,600` | `bitDiffs = 0` (`maxAbs = 0`) |
| `bloom_high_1440p` | `128` | `0.0127 ms` (`0.0117`) | `+4.3%` | `-8.6%` (`0.0116`) | `+4.3%` (`0.0132`) | `-2.3%` (`0.0124`) | `872 / 921,600` | `bitDiffs = 0` (`maxAbs = 0`) |
| `dusk_mist_1440p` | `128` | `0.0185 ms` (`0.0178`) | `-0.9%` | `-8.5%` (`0.0170`) | `+16.2%` (`0.0215`) | `+0.9%` (`0.0187`) | `409 / 921,600` | `bitDiffs = 0` (`maxAbs = 0`) |
| `stress_spore_1440p` | `128` | `0.0140 ms` (`0.0126`) | `-5.0%` | `-11.0%` (`0.0125`) | `-7.4%` (`0.0130`) | `+2.4%` (`0.0144`) | `312 / 921,600` | `bitDiffs = 0` (`maxAbs = 0`) |

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ecology/pass.browser.test.ts` — **`1/1 (2/2)` PASS** on Apple M4 Pro (`frame CPU+submit: best=0.095 ms`, `1.00x`, 10x CI cap `50 ms`)
- `pnpm --filter @arcward/render exec vitest run --project node` — **`151/151`** PASS (`0` raw `performance.now()` in `*.test.ts`)
- `pnpm --filter @arcward/render exec tsc --noEmit` — **PASS**
- `pnpm exec biome check packages/render/src/ecology/` — **PASS**
- `node tools/check/src/cli.ts` — **PASS**
