# 2026-12-13 — Perf: Apple Metal 3 `gpu.prepass` & `gpu.terrain` hill-climb (#5834)

**Owner:** `[antigravity opus-5.5-high]` (started as `[antigravity gemini-4-neon-high]`)
**Issue:** #5834 · **Pull request:** #5835

## Scope

`packages/render/src/terrain/**` (excluding the WASM modules owned by #5830), `packages/render/src/prepass/**`, and this log.

## What this pull request now contains (Batch 6, zero-visual-change set)

Only changes that leave every rendered pixel the same are kept; everything else from Batches 1–5 is reverted (see the experiment table).

1. **Cache-friendly index order (`mesh.ts`).** Fine (`65x65`) and coarse (`33x33`) tile surface triangles are emitted in 8-quad-wide vertical strips (9 vertices per strip row) instead of full 64-quad rows. The triangles, winding and skirts are unchanged; only their order differs, and every consumer draws the full index range. On a modelled 32-entry FIFO post-transform cache, misses drop from about 1.01 to under 0.60 per triangle (`mesh.test.ts`). `WaterPass` reuses the same builders and gets the same ordering.
2. **Lean prepass entry points (`prepass.wgsl`, `pass.ts`, `spec-constants.ts`).** The terrain prepass WGSL moved verbatim out of `pass.ts` into `prepass.wgsl` (`pass.ts` 3,863 -> 3,647 LOC). New `vsPrepassLean`/`fsPrepassLean` and `vsPrepassFarLean`/`fsPrepassFarLean` run whenever the frame has no Option B window cutout, no digging cutout and no rim-edge tile in that band. They drop the varyings only those features read, cutting per-vertex output from 92 B to 60 B (near) and from 44 B to 20 B (far). Their fragment output matches `fsPrepass` (`TER_SURFACES_ACTIVE = 0`, including the parent-slope morph) and `fsPrepassFar`. The one difference is that motion uses a pre-scaled previous clip position, which is algebraically the same value. The full entry points still serve cutout, dig (#5785) and rim frames. Rim-edge presence is now a key bit (`256` near, `16` far), so lean and full pipelines never share a cache entry.

## Interleaved Apple Metal 3 measurements

All runs: `apple · metal-3`, `isSoftwareAdapter: false`, `--enable-dawn-features=disable_timestamp_query_quantization`, MacBook Retina scenes at `2429x1518` high, `ABBAABBA` with 3 s per run and a discarded warm-up per side. "Normalised" divides by `gpu.resolve` (gate) or `gpu.post` (about 0.30 ms and steady across runs) to factor out Apple GPU clock changes between browser launches.

| Batch | Contents | Baseline | Result | Decision |
| --- | --- | --- | --- | --- |
| 1 (`adc2ce18a`) | 3 extra far buckets (`BUCKET_COUNT = 11`), `TER_HAS_SEASON`, prepass varying trims, faster hash | `75f89b02b` | Raw -4.7..-19.1%, but normalised only -1.3..-2.1% with overlapping IQRs; prepass +0.3..+7.4% from the extra pipelines | Reverted |
| 2 | Batch 1 + `COARSE_MESH_MIN_LEVEL_HIGH = 3`, `maxAnisotropy 4`, cubic noise | `75f89b02b` | +2.3..+3.4% normalised on `into-the-ground` and `great-bare` | Reverted |
| 4 | `BUCKET_COUNT = 8`, lean prepass, 228 m `fsSurfacesFar` promotion, secondary-layer macro skip, dry 1-tap material, planar snow | `75f89b02b` | Raw `great-bare` terrain -13.8%, prepass -13.6%, but clock swings (`gpu.resolve` 0.865..1.469 ms) left IQRs overlapping | Superseded |
| 5 (`29534dd85`) | Batch 4 + strip index order + `COARSE_MESH_MIN_LEVEL_HIGH = 3` + `tapB` early skip | `a9faa70f0` | `coastal` terrain 2.503 -> 2.591 ms (+3.5%, +4.5% normalised: regression); `great-bare` terrain +0.5%, prepass -2.3% (neutral); `into-the-ground` terrain -5.8%, prepass -2.6% (neutral, IQRs overlap) | Reverted except strip order + lean prepass |
| 6 (this PR) | Strip index order + lean prepass only | latest `main` | Pending (see below) | — |

Note that latest `main` already measures prepass at 0.68–0.82 ms on these scenes (0.84–1.10 ms against `75f89b02b`), so much of the headroom #5834 targeted was taken by work that landed the same day.

### Batch 6 result

Pending the next `[chromium-slot]` turn.

## Verification

- Node: `pipeline-constants.test.ts` (#5074 stage reachability), `src/terrain/`, `src/prepass/`, `src/terrain-clipmap/`, `src/water/`: 24 files, 191 tests pass.
- Off-GPU strict check and the Metal 3 browser suite: recorded on the pull request.
