# Waves 43–45: Unified Logic Benchmark Runner & Organic Zero-Blender Geometry

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (2026-12-13)
- Related: `docs/design/74-logic-bench-runner-and-organic-geometry.md`, `docs/design/70-llm-wasm-decision-framework.md`, `docs/design/71-offline-nano-banana-pbr-asset-forge.md`, `docs/design/72-spore-procedural-uniqueness-and-world-experiences.md`, `#5853`, `#5854`, `#5855`, `#5856`, `#5857`, `#5859`, `#5860`

## Context

Following Wave 42's hardware Metal 3 hill-climbing (`#5834`, `#5838`) and repo-wide WASM linear memory bounding (`#5829`–`#5832`), Arcward identified two compounding gaps across its CPU logic benchmarks and procedural 3D art pipeline:

1. **Fragmented logic benchmarking across 18 non-GPU packages:** While Wave 38 (`docs/design/70-llm-wasm-decision-framework.md`) added per-package `*.bench.ts` coverage and WASM lifecycle accounting, packages lack a standardized `ABBA` algorithmic variant comparison contract (`pure-ts` vs `algo-ts` vs `wasm-scalar` vs `wasm-v128-simd`), a single cross-subsystem CLI scoreboard with regression gating, and live measured ledger ingestion into `/benchmarks`.
2. **Faceted procedural geometry and blocky placeholder avatars:** Several built-in render assets (`packages/render/src/artifacts/` 6-sided flat frustums, `packages/render/src/hero-landmarks/` unindexed 8-sided monoliths/arches, mid-distance terrain ridge facets in `packages/render/src/terrain/`, and placeholder explorer limbs in `packages/render/src/avatars/`) show angular low-poly silhouettes without a shared vertex-welding, crease-normal, cubic Bézier lathe, and edge-bevel geometry toolkit. Meanwhile, introducing external Blender build steps would violate Arcward's zero-3P-toolchain discipline (`AGENTS.md` Rule 12), and altering legacy terrain coordinates would break existing `/w/` shared worlds.

## Decision

Paul approved launching **Waves 43–45 under Design 74** (`docs/design/74-logic-bench-runner-and-organic-geometry.md`) with three explicit architectural choices:

1. **Choice A1 — Execute Waves 43 -> 44 -> 45 in order:**
   - **Wave 43 (Unified Logic Benchmark Runner & First Organic Mesh Wave, `#5853`–`#5857`):**
     - **Wave 43-A1 (`#5853`):** Add `@arcward/perfkit` `defineLogicBench` / `runLogicBench` / `LogicBenchReport` (`packages/perfkit/src/logic-bench.ts`) enforcing interleaved `ABBA` scheduling across `ts`, `algoV2`, `wasmScalar`, and `wasmSimd` variants, mandatory parity checks (`0-ulp`, `exact-int`, or tolerance `maxAbsDiff`), `p50Us`/`p95Us`/IQR/speedup/alloc metrics, and WASM lifecycle fields (`wireBytesGz`, `coldInitMs`, `linearMemPages`, `breakEvenCalls`), with zero third-party dependencies.
     - **Wave 43-A2 (`#5854`):** Add `pnpm --filter @arcward/tool-bench run bench:logic` cross-subsystem discovery runner (`tools/bench/src/logic/`), `--filter` / `--variants` / `--json` / `--compare <baseline.json>` (`> 5%` non-overlapping IQR regression check), and live `logic-ledger.json` ingestion in `tools/bench/src/public-export/`.
     - **Wave 43-B1 (`#5855`):** Build the shared zero-Blender procedural mesh kernel (`packages/render/src/models/mesh-ops/`): spatial vertex welding, configurable crease-angle area/angle-weighted smooth normals, cubic Bézier revolution lathes, architectural edge chamfer/bevel helpers, strict outward CW winding (`frontFace: 'cw'`), and a bounded WAT/WASM `v128` SIMD kernel (`<= 4,096 B`, explicit `(memory N M)`, `0` imports) verified against TS parity and `ABBA` microbenchmarks.
     - **Wave 43-B2 (`#5856`):** Upgrade `packages/render/src/artifacts/` and `packages/render/src/hero-landmarks/` via `mesh-ops` to smooth 16–20-segment curved Bézier lathed artifacts and indexed chamfered/beveled monoliths, 24-segment portal arches, and curved beacon domes, preserving `-2.0 m` ground embed, strict outward CW winding, and Apple Metal 3 pass budgets.
     - **Wave 43-C (`#5857`, staged cleanly after Wave 42 `#5834`):** Add $C^1$ smooth height-tile normal filtering in `terrain.wgsl` and curvature-biased CDLOD ridge screen-space tessellation in `packages/render/src/terrain/` without changing `packages/worldgen` height coordinates or digging cutouts.
     - **Wave 43-D (`#5859`, Track C dev bridge):** Add a zero-3P-dependency, strictly dev-only Gemini Nano Banana 3 Studio Bridge (`tools/models/src/nano-banana/` + `apps/web/dev/sculpt-nano-banana-middleware.ts`, `0 B` in prod `dist/`) reading `GEMINI_API_KEY` / `GOOGLE_API_KEY` strictly server-side with `100%` offline fallback and Rule 5 `prompt.json` + SHA-256 + `SOURCE.md` provenance export.
   - **Wave 44 (Versioned Smooth-Terrain Generator, Ringworld Explorer Suit & Sculpt Studio):**
     - Implement **Choice A2** (versioned smooth-terrain generator default for new rings, preserving legacy `/w/` worlds), **Choice A3** (stylized sci-fi Ringworld Explorer suit authored without Blender), and **Wave 44-Studio (`#5860`)** (dev/workbench-only interactive WebGPU `/wb/sculpt/` 3D Model Editor with 3D feedback pins, Nano Banana 3 blueprint planes/relief preview, `MODEL_VERTEX_LAYOUT` `.glb` export, and headless Metal 3 6-view turnaround shot CLI in `tools/bench/src/sculpt-shot/`).
   - **Wave 45 (Cross-Subsystem Logic Hill-Climbing & Remaining Organic Passes):**
     - Systematically hill-climb CPU/WASM hotspots surfaced by `bench:logic` `ABBA` runs, and roll `mesh-ops` smoothing + Design 71 colour-free PBR surfaces out to remaining faceted render props while keeping all existing world coordinates stable.

2. **Choice A2 — Versioned smooth-terrain generator as the default for new rings only:**
   - New rings created after the Wave 44 generator ships will default to a newly versioned smooth-terrain generator module in `packages/worldgen/src/generators/` tuned to minimize sharp geometric aliasing while keeping `0-ULP` determinism.
   - Existing versioned generators (e.g. `ring-v1`) and saved `/w/` shared worlds remain immutable at their existing coordinates so player builds, shared digs, landmarks, and sidekick replay remain byte-for-byte compatible.

3. **Choice A3 — Stylized sci-fi Ringworld Explorer suit via zero-Blender SDF + subdivision + Nano Banana 3:**
   - Replace blocky placeholder explorer geometry in `packages/render/src/avatars/` with a stylized sci-fi Ringworld Explorer suit generated purely via offline/build-time procedural SDF contouring + subdivision/smoothing (`packages/render/src/models/mesh-ops/`) and colour-free PBR detail skins authored through Wave 39's Offline Nano Banana 3 Asset Forge (`docs/design/71-offline-nano-banana-pbr-asset-forge.md`).
   - Zero Blender, DCC binary tools, or new third-party runtime dependencies are introduced.

## Consequences

- **Unified CPU/WASM accountability:** Every non-GPU optimization must prove parity (`0-ulp`/`exact-int`/`maxAbsDiff`) and `ABBA` non-overlapping IQR improvement via `bench:logic`, feeding real measured numbers into `/benchmarks`.
- **Zero-Blender procedural craft:** Arcward upgrades faceted artifacts, hero landmarks, terrain silhouettes, and explorer avatars inside TypeScript + bounded `v128` SIMD WAT/WASM + offline Nano Banana 3 PBR skins, adding zero external toolchain requirements for contributors or CI/worktrees.
- **Strict shared-world backward compatibility:** Existing `/w/` coordinates and persisted `shared_edit_ops` remain untouched when Wave 44 introduces the new default versioned smooth-terrain generator.
