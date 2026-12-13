# 64 — Performance Dashboard, WAT/WASM Decision Harness, and Auto-Research Hill-Climbing Loop

Status: **design for `#5376` (Track B — Long-Term Performance Engineering Engine)**  
Parent: `#5374` | Related: `#4722`, `#4765`, `#5307`, `08-performance-and-observability.md`, `34-rendering-pipeline.md`

## Purpose

Move Arcward from ad-hoc one-off speedups to a continuous, measurable, self-verifying performance engineering engine across CPU (`worldgen`, `sim`, `render.encode`, `audio`), WebGPU (`gpu.*`), cold boot, bundle size, and VRAM.

Every optimization must clear four invariants before landing:
1. **Correctness parity first:** `0-ULP` bit-exact (`BigUint64Array` / `Object.is`) for deterministic pure CPU/WASM math, `< 1e-3` fp16/shader parity for GPU passes, and zero visual regressions.
2. **Interleaved statistical measurement:** `BAAB` / `ABBAABBA` paired blocks so thermal throttling, DVFS frequency scaling, and background GC drift never masquerade as a speedup.
3. **Hard regression & binary caps:** every `.wasm` kernel compiles strictly `<= 4,096 B` with `0` external imports and retains a pure-TS fallback (`workerd`-safe); every GPU pass stays within its hardware-tier ceiling.
4. **Persistent memory of failed ideas:** both kept wins and rejected/reverted experiments are logged to an append-only ledger so agents never retry dead ends.

---

## 1. Hardware-Tiered Budgets

| Profile | Target Hardware | Resolution | Frame Budget | GPU Budget | Boot Pipelines |
| --- | --- | --- | --- | --- | --- |
| `mobile` | Mobile WebGPU / low-power iGPU | `960×540` | `16.6 ms` (60 fps) | `<= 8.0 ms` | `<= 24` |
| `laptop` | Integrated laptop GPU (`low` quality) | `1920×1080` | `16.6 ms` (60 fps) | `<= 8.0 ms` | `<= 24` |
| `desktop` | Discrete / desktop GPU (`high` quality) | `2560×1440` | `16.6 ms` (60 fps) | `<= 12.0 ms` | `<= 24` |
| `retina` | Apple Metal 3 HiDPI (`high` quality) | `2429×1518` / `2880×1800` | `16.6 ms` (60 fps) | `<= 12.0 ms` (`<= 8.0 ms` stretch) | `<= 24` |

Core CPU & subsystem ceilings (from `packages/core/src/budgets.ts`):
- `sim`: `<= 2.0 ms/frame`; `renderCpu`: `<= 3.0 ms/frame`; `ui`: `<= 1.0 ms/frame`; `mainThreadBlockMs`: `<= 50 ms`
- `tileGenMs`: `<= 4.0 ms`; `overviewMs`: `<= 300 ms`; `heightAtUs`: `<= 5 µs`; `waterAtUs`: `<= 2 µs`
- `modelsVramMb`: `<= 64 MiB`; per-pass `gpu.*` ceilings defined in `SCOREBOARD_PASS_BUDGETS_MS` (`tools/bench/src/scoreboard.ts`).

---

## 2. WAT/WASM vs JS/TS Objective Decision Harness

Hand-written `.wat -> .wasm` kernels shine in tight numeric inner loops, but hurt or waste effort when dominated by JS heap allocations, `Map`/`Set` lookups, string formatting, or host callbacks.

`tools/bench/src/auto-research/wat-vs-ts.ts` scores candidate hotspots objectively using:

| Classification | Criteria | Action |
| --- | --- | --- |
| `WAT_RECOMMENDED` | Numeric loop >= `1.5 ms`/batch (or >= `500` calls/s with batch/SOA amortisation), zero heap allocs & zero JS callbacks per sample, estimated `.wasm` `<= 4,096 B` with `0` imports, observed/expected speedup `>= 3.0×` | Author `0-ULP` `.wat` kernel (`build.ts --check`, bounded `WebAssembly.Memory`, `atob`-free decode, TS fallback) |
| `ALGO_TS_FIRST` | `Map`/`Set` string keys, O(N²) scans, duplicate frame probes, or object allocations dominate runtime before arithmetic | Refactor algorithm/data layout first (integer keys, `BoundedCellCache`, SOA typed arrays, early-outs), then re-profile |
| `SKIP` | Cold path (`< 0.5 ms` batch / `< 0.1 ms` frame impact) or JS<->WASM marshaling exceeds gain (`< 1.3×`) | Leave in clean pure TS |

### Verified Repo Reference Matrix

| Kernel | Binary Size | Imports | Pure TS | WAT/WASM | Speedup | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `worldgen/telescope` (`telescopeView` + `telescopePatch`) | `3,656 B` + `1,858 B` | `0` | `8.59 ms` | `0.365 ms` | `23.5×` | `WAT_RECOMMENDED` |
| `worldgen/generators/overview-wasm` (`oneill-banded-v1`) | `3,874 B` | `0` | `203.48 ms` | `3.72 ms` | `54.7×` | `WAT_RECOMMENDED` |
| `worldgen/generators/overview-wasm` (`oneill-habitat-v1`) | `3,874 B` | `0` | `351.68 ms` | `6.47 ms` | `54.3×` | `WAT_RECOMMENDED` |
| `worldgen/generators/overview-wasm` (`topopolis-v1`) | `3,874 B` | `0` | `404.96 ms` | `9.31 ms` | `43.5×` | `WAT_RECOMMENDED` |
| `worldgen/hull` (`hullSurfaceInto` 1,024 fine) | `4,053 B` | `0` | `2.81 ms` | `0.26 ms` | `10.8×` | `WAT_RECOMMENDED` |
| `sim/fauna/herd-wasm` (`stepFauna` with ecology) | `3,780 B` | `0` | `0.277 ms` | `0.032 ms` | `8.64×` (`24.26×` steer) | `WAT_RECOMMENDED` |
| `sim/atlas/wasm` (512-feature scan) | `<= 4,096 B` | `0` | `3.336 µs` | `0.389 µs` | `8.58×` | `WAT_RECOMMENDED` |
| `worldgen/ecology/init-wasm` (`createEcologyGrid`) | `3,054 B` | `0` | `—` | `< budget` | `—` | `WAT_RECOMMENDED` |

---

## 3. Auto-Research Hill-Climbing Loop

Implemented in `tools/bench/src/auto-research/hillclimb.ts`:

```
  [1. Profile & Rank #1 Hotspot]
               |
               v
  [2. Check Ledger (skip known dead ends)]
               |
               v
  [3. Formulate Single Focused Hypothesis]
      (algorithmic, SOA, cache-tiling, f16 ALU, loop unroll, WAT/WASM)
               |
               v
  [4. Parity Gate (0-ULP CPU / < 1e-3 GPU + test suite)]
        |-- FAIL --> record `revert-parity` in JSONL ledger --> [Rollback]
        v PASS
  [5. Interleaved BAAB / ABBAABBA Statistical Gate]
      - Compare median delta % + absolute ms floor
      - Optional DVFS normalization (dividing target pass by stable ref pass)
      - Require non-overlapping IQR (candidate Q3 < baseline Q1) or paired majority wins
      - Verify sibling / memory / binary-cap guardrails
        |-- NEUTRAL / REGRESSION --> record `revert-*` in JSONL ledger --> [Rollback]
        v STRICT WIN
  [6. Record `keep` in Ledger & Keep Change]
```

### Statistical Acceptance Gate Rules

- **Schedule:** Interleaved `'BAAB'` (`4` samples per arm minimum) or `'ABBAABBA'` (`8` samples per arm for Retina Metal 3 runs). Never run all baseline runs before all candidate runs in a single contiguous block (`AAAA...BBBB`), which aliases thermal ramp onto one arm.
- **Minimum Effect:** Candidate median must improve by at least `minImprovementPct` (default `2.0%`) **and** at least `minImprovementAbsMs` (default `0.005 ms` GPU / `0.02 ms` CPU) unless operating on microsecond kernels.
- **Spread / Stability Gate:** By default, `requireNonOverlappingIqr: true` requires `candidate.q3 < baseline.q1` (zero interquartile overlap), plus paired-block majority wins (`pairedWins / pairs > 0.5`).
- **DVFS Normalization:** When raw GPU pass timestamps show global clock drift (e.g. Metal 3 frequency scaling across runs), supply paired `referenceSamples` (such as a mostly-static baseline pass) to evaluate both raw and normalized ratios cleanly.

---

## 4. Self-Contained Performance Dashboard

`tools/bench/src/auto-research/dashboard.ts` renders a zero-dependency standalone HTML report combining:
1. **Hardware Tier & GPU Pass Budget Chart:** inline SVG horizontal bars against `mobile`/`laptop`/`desktop`/`retina` pass ceilings.
2. **WAT/WASM vs JS/TS Decision Matrix:** speedup bars, `.wasm` size vs `4,096 B` cap, import count, and ROI verdicts.
3. **Cold-Boot, Bundle & VRAM Scorecards:** entry JS raw/gzip bytes, boot pipeline count, VRAM MiB, and regression deltas.
4. **Auto-Research Hill-Climbing Ledger:** interactive `All` / `Kept` / `Reverted` filterable timeline and cumulative gain SVG plot built strictly with safe `createElement` / `createElementNS` / `textContent` DOM APIs (zero HTML string injection sinks).

---

## 5. Next-Gen WebGPU Research Track (`#5376` Phase 2+)

Longer-term structural rendering milestones gated behind feature flags and hardware-profiled `ABBAABBA` checks:
1. **Visibility Buffer + Tile Material Classification:** decouple primary triangle rasterization (`u32` instance/triangle ID) from surface shading to eliminate overdraw during dense terrain + foliage overlap.
2. **GPU-Driven Indirect Culling & Hi-Z Occlusion:** compute-built Hi-Z mip pyramid + indirect draw-argument compaction so occluded terrain tiles, trees, and structures submit `0` vertex/fragment work.
3. **Unified Compute Instancing:** cull and pack distant trees, groundcover, and rocks in shared compute passes (`render.encode` CPU reduction).
4. **TAAU (Temporal Antialiasing & Upscaling):** decouple primary internal render scale (`0.67×–0.75×`) from native HiDPI presentation (`2880×1800`).
5. **Aerial-Perspective Froxels:** 3D view-frustum froxel LUT uniting sky scattering, haze, sun shafts, and cloud in-scattering in a single volume sample per fragment.
