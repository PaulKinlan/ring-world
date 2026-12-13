# 74. Unified Logic Benchmark Runner & Organic Zero-Blender Geometry (Waves 43–45)

- **Status:** Accepted (`docs/decisions/2026-12-13-waves-43-45-bench-logic-and-organic-geometry.md`, Decided by Paul on 2026-12-13)
- **Date:** 2026-12-13
- **Related:** [70-llm-wasm-decision-framework.md](70-llm-wasm-decision-framework.md), [71-offline-nano-banana-pbr-asset-forge.md](71-offline-nano-banana-pbr-asset-forge.md), [72-spore-procedural-uniqueness-and-world-experiences.md](72-spore-procedural-uniqueness-and-world-experiences.md), [08-performance-and-observability.md](08-performance-and-observability.md), `#5853`–`#5857`, `#5859`, `#5860`

---

## 1. Purpose and Non-Negotiable Invariants

Waves 43–45 pair two complementary tracks approved by Paul:

1. **Unified Logic Benchmarking (`Waves 43-A -> 45`):** Give all 18 CPU/logic subsystems (`packages/*`, `apps/web`, `apps/collector`) one zero-dependency `ABBA` variant-comparison contract (`defineLogicBench` / `runLogicBench`), one cross-subsystem scoreboard CLI (`pnpm --filter @arcward/tool-bench run bench:logic`), and live measured ingestion into `public-export` for `https://arcward.app/benchmarks`.
2. **Organic Zero-Blender Geometry & Sculpt Studio (`Waves 43-B/C/D -> 45`):** Eliminate flat-shaded, polygonal 6–8-sided silhouettes in artifacts, hero landmarks, terrain horizons, and player explorer avatars using procedural TypeScript geometry + bounded `v128` SIMD WAT/WASM (`mesh-ops`), Offline Nano Banana 3 PBR skins, a strictly dev-only Nano Banana 3 Studio Bridge (`#5859`), and the interactive `/wb/sculpt/` WebGPU 3D Model Editor + headless turnaround CLI (`#5860`) — without Blender, external asset compilers, or breaking existing `/w/` coordinates.

### Non-Negotiable Architecture Rules

- **Zero new third-party dependencies:** `packages/perfkit`, `tools/bench`, and `packages/render/src/models/mesh-ops/` use Node/TypeScript built-ins and workspace packages only (`AGENTS.md` Rule 12).
- **Bounded WASM linear memory everywhere:** Every new `.wat`/`.wasm` kernel (including `mesh-ops`) must fit `<= 4,096 B`, declare zero host imports where pure compute allows, and specify explicit upper memory bounds `(memory N M)`.
- **Parity before speedup:** No candidate algorithmic variant (`algoV2`, `wasmScalar`, `wasmSimd`) is valid unless output matches the reference implementation within an explicit gate (`0-ulp`, `exact-int`, or configurable `maxAbsDiff`).
- **Strict outward CW winding & ground embedding:** All organic render geometry keeps `frontFace: 'cw'` outward-facing triangle winding, finite coordinates/normals, `-2.0 m` structural embed on grounded monuments, and zero WebGPU validation errors.
- **Coordinate immutability for legacy rings:** Terrain normal filtering (`Wave 43-C`) runs purely in vertex/fragment shading; Wave 44's smooth-terrain generator applies solely as a newly versioned default for new rings so legacy `ring-v1` and `/w/` shared-world edits stay exact.
- **Zero client secrets & `0 B` production footprint for dev tools:** The Nano Banana 3 Studio Bridge (`#5859`) reads `GEMINI_API_KEY` / `GOOGLE_API_KEY` strictly server-side in local Node CLI / Vite dev middleware (`process.env`, never client-bundled, logged, or deployed to `apps/collector`, `0 B` in prod `dist/`) with `100%` offline fallback when unconfigured; `/wb/sculpt/` (`#5860`) stays isolated to dev/workbench bundles (`0 B` on bare `/`).

---

## 2. Unified Logic Benchmark Architecture (Wave 43-A)

```mermaid
flowchart LR
  S["Package *.bench.ts Suites (18 Subsystems)"] -->|"defineLogicBench()"| C["@arcward/perfkit ABBA + Parity Contract (#5853)"]
  C -->|"bench:logic CLI"| R["tools/bench/src/logic Runner (#5854)"]
  R -->|"--compare baseline.json"| G["Regression Gate (> 5% non-overlapping IQR)"]
  R -->|"logic-ledger.json"| P["tools/bench/src/public-export"]
  P --> B["https://arcward.app/benchmarks"]
```

### 2.1 `@arcward/perfkit` Variant & Parity Contract (`#5853`)

`packages/perfkit/src/logic-bench.ts` (re-exported via `packages/perfkit/src/index.ts`) defines the unified microbenchmark schema shared across subsystems:

| Element | Purpose | Key Fields / Behavior |
| --- | --- | --- |
| `defineLogicBench` | Declarative benchmark spec binding shared setup inputs, parity mode, and named variants | Variants: `'ts' \| 'algoV2' \| 'wasmScalar' \| 'wasmSimd'`; parity gates: `'0-ulp' \| 'exact-int' \| { maxAbsDiff: number }` |
| `runLogicBench` | Executes mandatory pre-timing parity check, interleaved `ABBA` timing schedule, and optional allocation tracking | Cancels thermal drift and CPU frequency boost; rejects parity failures before emitting speedups |
| `LogicBenchReport` | Serializable JSON summary consumable by `bench:logic` and `public-export` | Per-variant `p50Us`, `p95Us`, `iqr`, `iqrOverlap`, `speedupX`, `allocBytesDelta`, plus WASM lifecycle (`wireBytesGz`, `coldInitMs`, `linearMemPages`, `breakEvenCalls`) |

### 2.2 Cross-Subsystem `bench:logic` Runner & Regression Gate (`#5854`)

`tools/bench/src/logic/` exposes `pnpm --filter @arcward/tool-bench run bench:logic`:

1. **Discovery:** Scans `packages/*` and `apps/*` for compatible `*.bench.ts` logic suites, supporting `--filter <glob>`, `--variants <list>`, `--json <path>`, and `--compare <baseline.json>`.
2. **Ranked Scoreboard & Regression Check:** Outputs a ranked table sorted by median call cost and non-overlapping IQR deltas, flagging any candidate or branch change showing `> 5%` regression with non-overlapping IQRs relative to baseline.
3. **Live Public Export Wiring:** Updates `tools/bench/src/public-export/` to ingest measured `logic-ledger.json` entries when present on disk while degrading gracefully to static workspace inventory when absent.

---

## 3. Zero-Blender Organic Geometry Pipeline (Wave 43-B & Wave 43-C)

### 3.1 Shared `mesh-ops` Engine & Bounded `v128` SIMD Kernel (`#5855`)

Located strictly in `packages/render/src/models/mesh-ops/`, providing reusable organic & architectural geometry primitives:

- **Spatial Vertex Welding:** Hash-grid vertex deduplication within configurable positional epsilon, preserving distinct UV/material seams while fusing shared edges cleanly.
- **Crease-Angle Smooth Normals:** Area- and angle-weighted vertex normal accumulation partitioned by configurable `creaseDeg` (default e.g. `38°`) so silhouettes curve continuously without washing out crisp machined rims or steps.
- **Cubic Bézier Revolution Lathes:** Variable-profile closed radial sweeps (`N` longitudinal segments × smooth Bézier profiles) with strict outward clockwise winding (`frontFace: 'cw'`).
- **Architectural Edge Bevel / Chamfer:** Clean chamfer generation for monoliths, pedestals, arches, and hard-surface explorer armor plates.
- **Bounded WAT/WASM `v128` SIMD Kernel:** Compact (`<= 4,096 B`) SIMD normal accumulation / smoothing kernel with explicit `(memory N M)`, zero imports, pure TypeScript fallback, `< 1e-5` numerical parity verification, and `ABBA` `measureBudget` proof.

### 3.2 Smooth Artifacts & Hero Landmarks (`#5856`)

Replaces two primary low-poly eyesores across `packages/render/src/artifacts/` and `packages/render/src/hero-landmarks/`:

| Asset Group | Legacy Mesh | Wave 43-B2 Upgrade | Invariants Preserved |
| --- | --- | --- | --- |
| Physical Artifacts (`packages/render/src/artifacts/`) | 6-sided flat frustums (`bottle`, `chime`, `relic`) | 16–20-segment Bézier-lathed profiles with smooth shoulders, necks, beveled rings, and crease-angle smooth normals | Zero validation errors; strict CW winding; within existing GPU pass budgets |
| Hero Landmarks (`packages/render/src/hero-landmarks/`) | Unindexed flat-shaded 8-sided monoliths & coarse primitives | Indexed fluted/chamfered monolith shafts, smooth 24-segment Transit Portal arches, and curved Waypoint Beacon domes | Exact `-2.0 m` ground embed; strict outward CW winding; Metal 3 budgets held |

### 3.3 GPU Terrain $C^1$ Normals & Curvature-Biased CDLOD (`#5857`)

Staged cleanly after Wave 42's Metal 3 terrain/prepass hill-climb (`#5834` / `PR #5835`):

1. **$C^1$ Height-Tile Normal Filtering (`terrain.wgsl`):** Replaces piecewise flat triangle normal steps across mid-distance CDLOD patches with smooth $C^1$ analytical/bicubic-filtered height-tile normals, eliminating faceted horizon shading without touching worldgen heights.
2. **Curvature-Biased CDLOD Weighting:** Concentrates CDLOD screen-space error subdivision along high-curvature ridge silhouettes while letting flat plains and oceans step down early, targeting neutral or improved Apple Metal 3 frame time with full 3D digging cutout parity (`#5785`).

### 3.4 Dev-Only Gemini Nano Banana 3 Studio Bridge (Wave 43-D, `#5859`)

Provides a clean, zero-3P-dependency (`fetch` built-in) local authoring bridge under `tools/models/src/nano-banana/**` and Vite dev-only middleware `apps/web/dev/sculpt-nano-banana-middleware.ts` (`GET /_/sculpt/nano-banana/status`, `POST /_/sculpt/nano-banana`, disabled in prod builds with `0 B` in `dist/`):

- **Three Studio Generation Modes:**
  1. **Orthographic Concept Blueprints (`blueprint`):** Front / Side / Back / 3-4 turnaround reference plates for viewport alignment behind 3D procedural meshes.
  2. **Colour-Free PBR Relief Skins (`pbr-relief`):** Seamless grayscale height -> tangent-space normal + roughness/metallic + AO textures routed through Design 71's seamless-tiling and tilt-repair pipeline (`docs/design/71-offline-nano-banana-pbr-asset-forge.md`).
  3. **Image-to-Relief Displacement Stamps (`relief-stamp`):** Grayscale height/carving masks for SDF and subdivision displacement.
- **Security, Config & Offline Fallback:** Reads `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) strictly server-side via `process.env` with configurable `ARCWARD_NANO_BANANA_MODEL`; unit tests run against mocked HTTP `fetch` (`0` network calls); missing credentials gracefully return `{ configured: false, offlineFallback: true }` so local PNG/JPG plates and checked-in `assets/` continue working 100% offline.
- **Provenance Export:** Emits Rule 5 metadata (`prompt.json` + SHA-256 + `SOURCE.md` snippet) alongside generated `.png` / `.ktx2` skins.

---

## 4. Waves 44–45 Roadmap (Approved Choices A2 & A3)

### 4.1 Wave 44-A: Versioned Smooth-Terrain Generator Default (Choice A2)

- **Scope:** Author a newly versioned terrain generator in `packages/worldgen/src/generators/` featuring multi-octave $C^1$-continuous ridge transitions, gentler glacial/coastal slopes, and fewer jagged single-tile spikes.
- **Versioning & Safety:** New rings created by default select this generator version; all existing versioned generators (`ring-v1` and named presets) remain intact and immutable so existing `/w/` shared worlds, landmarks, MCP tool coordinates, and client digging snapshots retain identical elevation and hash parity.

### 4.2 Wave 44-B: Stylized Sci-Fi Ringworld Explorer Suit (Choice A3)

- **Scope:** Upgrade player & remote explorer avatar silhouettes (`packages/render/src/avatars/` and related explorer render assets) from blocky segments to a cohesive, stylized sci-fi **Ringworld Explorer suit** (contoured visor helmet, articulated shoulder pauldrons, chest harness/pack, tapered limb plates).
- **Zero-Blender Authoring:** Built procedurally using SDF silhouette sampling + subdivision/`mesh-ops` smooth normals (`packages/render/src/models/mesh-ops/`) paired with colour-free height/roughness/AO skins generated offline via Wave 39's Nano Banana 3 PBR forge (`docs/design/71-offline-nano-banana-pbr-asset-forge.md`), tinted dynamically in-shader per explorer identity.

### 4.3 Wave 44-Studio: Browser 3D Sculpt Studio (`/wb/sculpt/`) & Turnaround CLI (`#5860`)

Provides an interactive, dev/workbench-only WebGPU 3D Model Editor (`apps/web/workbench/sculpt/**` / `apps/web/src/workbench/sculpt/**`, `0 B` on bare `/`) plus an automated headless inspection CLI (`tools/bench/src/sculpt-shot/**`) so Paul and agents inspect, sculpt, annotate, and iterate on 3D geometry without Blender:

- **Interactive WebGPU Viewport:** Renders checked-in `assets/models/**/*.glb` or live procedural/`mesh-ops`/SDF recipes (`explorer-suit`, `artifacts`, `hero-landmarks`, `fauna`) under real Arcward lighting and province palettes with orbit/pan/zoom + turntable controls.
- **Inspection & Live Parametric Sculpt Controls:** Wireframe overlay, Smooth vs. Flat normals, UV / AO / Edge-Wear mask views, `LOD0` / `LOD1` / `LOD2` switch, province palette selector, live triangle/vertex/gzip-byte budget meter, and sliders for **Crease Angle (`0°–90°`)**, **Subdivision Level (`0 / 1 / 2`)**, **Taubin Smoothing iterations**, and SDF smooth-blend parameters.
- **Paul <-> Agent Feedback & Export Loop:** Surface click drops numbered **3D Feedback Pins** (`#1`, `#2`, ...) with short review notes; exports **Feedback JSON + 6-view Turnaround Contact Sheet PNG** (Front, Side, Back, 3/4, Top, Close-up) and **`MODEL_VERTEX_LAYOUT`-compliant `.glb` + Recipe JSON**.
- **Nano Banana 3 & Local Reference Integration:** Toggles semi-transparent **3D Blueprint Reference Planes** (Front / Side) via `/_/sculpt/nano-banana` or local PNG/JPG drop and previews Colour-Free PBR Relief Skins live on the mesh.
- **Headless Turnaround CLI (`tools/bench/src/sculpt-shot/`):** Playwright + real Metal 3 CLI outputting automated 6-view turnaround + wireframe + normal contact sheets for agent self-review before PRs open.

### 4.4 Wave 45: Logic Hill-Climbing & Full-World Organic Completion

- Run `pnpm --filter @arcward/tool-bench run bench:logic` across all 18 logic subsystems to guide deterministic JS/TS and bounded WASM `v128` SIMD optimizations (each gated by `ABBA` non-overlapping IQR wins and `--compare` checks).
- Extend `mesh-ops` bevels/lathes and Nano Banana 3 skins to remaining secondary faceted geometry while maintaining Wave 42's Apple Metal 3 frame budgets and zero third-party runtime dependencies.

---

## 5. Sharded Implementation Plan (Wave 43 Active)

| Wave | Task ID | Issue | Owned Area | Depends On |
| --- | --- | --- | --- | --- |
| 43 | `docs-waves-43-45` | `Refs #5853–#5857, #5859–#5860` | `docs/decisions/2026-12-13-waves-43-45-bench-logic-and-organic-geometry.md`, `docs/design/74-logic-bench-runner-and-organic-geometry.md`, `docs/design/README.md` | Paul approval (accepted) |
| 43-A1 | `perfkit-logic-bench` | `#5853` | `packages/perfkit/src/{logic-bench.ts,logic-bench.test.ts,index.ts}` | — |
| 43-A2 | `bench-logic-runner` | `#5854` | `tools/bench/src/{logic,public-export}/**`, `tools/bench/package.json` | `#5853` (parallel contract) |
| 43-B1 | `render-mesh-ops` | `#5855` | `packages/render/src/models/mesh-ops/**` | — |
| 43-B2 | `render-smooth-artifacts-landmarks` | `#5856` | `packages/render/src/{artifacts,hero-landmarks}/**` | `#5855` (can build parallel/mirror) |
| 43-C | `render-terrain-smooth-normals` | `#5857` | `packages/render/src/terrain/**` | `#5834` (`PR #5835`) |
| 43-D | `nano-banana-studio-bridge` | `#5859` | `tools/models/src/nano-banana/**`, `apps/web/dev/sculpt-nano-banana-middleware.ts` | — |
| 44 | `worldgen-smooth-terrain` / `explorer-suit` | TBD | Versioned smooth-terrain generator (A2) & stylized Explorer suit (A3) | Wave 43 (`#5855`+) |
| 44-Studio | `sculpt-editor-workbench` | `#5860` | `apps/web/{workbench,dev,src/workbench}/sculpt/**`, `tools/bench/src/sculpt-shot/**` | `#5855`, `#5859` (UI stageable in parallel) |
| 45 | Deferred until Wave 44 lands | TBD | Cross-subsystem `bench:logic` hill-climbing & remaining organic assets | Waves 43–44 |
