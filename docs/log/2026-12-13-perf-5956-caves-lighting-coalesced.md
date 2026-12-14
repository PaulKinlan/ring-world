# 2026-12-13 — Perf: `CavesLightingPass` coalesced 1440p path (#5956)

**Owner:** `[antigravity opus-5.5-high]`
**Issue:** #5956

## Scope

`packages/render/src/caves-lighting/**` and this log.

## Where the time went

Apple Metal 3 (`apple · metal-3`, `f16 = true`), 2560x1440, using the clock warm-up harness from #5889. The six variants were timed in a temporary (uncommitted) copy of the 1440p budget test, scene `wall_mixed` with features switched on one at a time. p50 on the coalesced path (lighting at full resolution inside the shared color pass); 2 runs agreed within 1%.

| Variant | p50 (ms) | Added by this feature |
| --- | --- | --- |
| P0, empty host pass (attachment load/store only) | 0.165 | fixed |
| P1, veil only | 0.165 | about 0 |
| P5, 4 point lights | 0.265 | +0.10 |
| P2, 4 point lights + headlamp | 0.280 | +0.115 |
| **P3, one starwell shaft** | **0.597** | **+0.43** |
| P4, everything (`wall_mixed`) | 0.753 | |

One shaft cost more than four point lights. Shafts were evaluated as `vec4` batches of four. Apple GPUs have no vector ALU, so each `vec4` op costs four scalar ops; with one shaft in the batch, three quarters of that work (vector `sqrt`, `smoothstep`, `exp2`, `inverseSqrt` per pixel) computed dead lanes.

## Change

`caves-lighting.wgsl`: `evalShaftBatch` loops over the batch's active lanes only (`min(runtimeShafts, 4)` for batch 0, `min(runtimeShafts, 8) - 4` for batch 1) using scalar math. Each lane runs the same per-component operations, masks and starwell guard as before. The `min(..., 60.0)` clamps apply to the lane sums exactly as they applied to `dot(..., vec4(1.0))`. Padding lanes were already rejected by `minSurfDist = 1e6`, so which shafts contribute is unchanged. `caves-lighting.test.ts`: the WGSL string assertions now match the scalar form, plus checks for the loop and lane bounds.

## Measurements

Interleaved `B A B A` in one slot (B = this change, A = `main`), with all six variants on both paths. p50 in ms:

| Variant | Path | A (main), runs 1/2 | B (this PR), runs 1/2 | Change |
| --- | --- | --- | --- | --- |
| P4 `wall_mixed` | coalesced full-res | 0.750 / 0.750 | 0.497 / 0.493 | **-34%** |
| P3 one shaft | coalesced full-res | 0.595 / 0.595 | 0.370 / 0.373 | -38% |
| P4 `wall_mixed` | standalone half-res | 0.463 / 0.464 | 0.332 / 0.330 | -29% |
| P3 one shaft | standalone half-res | 0.383 / 0.382 | 0.269 / 0.269 | -30% |
| P0, P1, P2, P5 (no shafts) | both | unchanged within 1% | unchanged within 1% | 0 |

- `wall_mixed_1440p` on the coalesced path is now about 0.50 ms, under the 0.58 ms target and the 0.65 ms hero budget (#5892). The asserted standalone path drops from 0.46 to 0.33 ms (budget 0.55 ms).
- p95 stayed within 1–2% of p50 for P3 and P4 in every run.

## Output parity

Each variant hashed the final 2560x1440 `rgba16float` frame.

- Variants without shafts (P0, P1, P2, P5) give **identical hashes** for A and B on both paths.
- Variants with the shaft (P3, P4) are **not bit-identical**. Summed decoded RGB over the whole frame differs by about 6e-10 relative (P4 coalesced: 10,181,075.8853 for A against 10,181,075.8916 for B; P3: 5,069,831.5801 against 5,069,831.5857). That is a handful of pixels flipping by one `f16` step, which fits floating-point rounding: the compiler fuses multiply-adds differently in the scalar and `vec4` forms. Visually the frames are the same; the 1440p and visual browser tests pass.

## Verification

- Typecheck, lint, caves-lighting Node tests and `pipeline-constants.test.ts` (#5074) pass.
- Full `pnpm check --strict` with the Metal 3 browser suite: recorded on the pull request.
