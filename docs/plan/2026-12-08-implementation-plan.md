# Implementation plan: from design to the first playable ring

Status: **proposed, for Paul to edit.** No task starts until Paul says go (AGENTS.md rule 2).
Written 2026-12-08 by Claude (Opus 5.5). It turns the design in `docs/design/` into
packages, contracts and tasks that many agents can build at the same time.

How to read it:

- This file is the **plan**: the shape of the code, the contracts between the parts, the
  tooling and the hosting. Agents read it once, then read their task.
- `docs/tasks/` holds **one file per task**. The format is in `docs/tasks/README.md`.
  A task file is everything an agent needs to start: goal, files it owns, contracts it
  consumes and produces, dependencies, and a definition of done.
- Where this plan and a design section disagree, the design section wins unless this
  plan says it is changing it. Anything here that changes a design decision is listed
  in "Open points" at the end.

## 1. The first milestone: M1 "Stand on the ring"

M1 is the step 3 scale prototype from the roadmap. It is the smallest thing that
exercises every seam in the architecture: workers, shared memory, deterministic
generation, the URL, telemetry and the Cloudflare deployment.

**What a person can do in M1**

1. Open `/r/<any-name>` and get a ring generated from the name, or
   `/r/<name>?class=great|orbital|small|tuned` to force a class (07).
2. Stand on the ground, walk, run and jump (a kinematic capsule controller), and switch
   to the debug fly camera, whose speed runs on a log scale from 1 m/s to 1,000 km/s
   (21, in PR 8).
3. See the arch rise into the sky, drawn from the same world function as the ground.
4. Watch day and night: shadow squares on a great ring, a rising and setting star on an
   orbital, artificial light (an axis line or a track sun) on small rings, with a
   time-speed control.
5. Switch between ring class presets from a small panel, to choose the first ring by
   eye (decision `2026-12-07-first-ring-by-eye`).
6. Copy a link that brings someone else to the same place, time and view.
7. Point the survey pointer at the ground or at the arch and read what it is (for M1,
   the sector name and kind of terrain) and how far away it is (20, in PR 8).
**What M1 proves (acceptance, checked by Paul)**

- Every item above works in current Chrome on a laptop with an integrated GPU at low
  quality, holding 60 frames per second on the benchmark scenes (section 13).
- Nothing in the page blocks the main thread for more than 50 ms; main-thread work per
  frame stays under 2 ms.
- A local run writes its telemetry, errors and browser reports to the local D1
  database, and `pnpm logs` shows them.
- A preview deployment on Cloudflare shows the same, with reports reaching the
  production collector.
- Golden tests pin the generator output for version `gen=1-dev` (no link promise yet, 07).

**Not in M1:** digging (10), life (12; trees and ground cover are the first thing in
M1.5, section 18), sound beyond a skeleton, multiplayer, fast
travel, HTML-in-canvas (the overlay path only), other browsers.

## 2. Repository layout

```
apps/
  web/                 the game page: index.html, boot, worker entry files, Vite config
  collector/           the Cloudflare Worker: serves the game, sets headers, receives telemetry
packages/              libraries, one job each, published nowhere (workspace only)
  core/                contracts only: types, constants, message and buffer layouts
  detmath/             deterministic maths (sin, cos, exp, log, atan2, pow) from + - * / sqrt
  rng/                 seeds, hashing, random streams
  noise/               periodic lattice noise and fractal combinations
  address/             world URLs: parse, format, normalise names, sector words
  content/             data files: ring classes, star classes (later biomes, themes)
  ringspec/            seed + overrides -> RingSpec, with physics coupling and corrections
  light/               day and night: where the star is and how lit a place is, per scheme
  worldgen/            the world function, chunks, and the overview used by the sky
  transport/           typed ports, request/response, job pool, shared-memory snapshots
  obs/                 tracing, counters, events, errors, browser reports, sinks
  input/               main-thread input capture into a snapshot
  sim/                 the local server: fixed tick, player movement, game clock
  render/              WebGPU: device, frame loop, passes; feature folders sky/, terrain/, atmosphere/
  ui/                  HTML overlay: preset picker, time control, share, perf HUD, errors
  audio/               AudioWorklet skeleton
tools/
  check/               boundary and layer checker, task-file linter
  logs/                `pnpm logs`: query the local telemetry database
  bench/               Playwright benchmark runner and scene files
  new-package/         `pnpm new:package <name>` scaffolder
docs/  assets/  demos/ as today
```

Each package has: `package.json` (with an `exports` field pointing at one entry file,
`src/index.ts`), `AGENTS.md` (purpose, contract, test command, budgets, what not to
touch), `src/`, tests next to code as `*.test.ts`, and optionally `workbench/` (a page
or script that runs the package alone). Package names are `@arcward/<folder>`.

### Layers (who may import whom)

Each package declares its layer in its own `package.json` as `"arcward": { "layer": N }`.
The checker (task `repo-scaffold`) fails if a package depends on a package of the same
or higher layer, or imports anything but another package's entry. No central table.

| Layer | Packages | Runs in |
| --- | --- | --- |
| 0 | `core` | anywhere |
| 1 | `detmath`, `rng` | anywhere |
| 2 | `noise`, `address`, `content` | anywhere |
| 3 | `ringspec`, `obs`, `transport` | anywhere (obs and transport use web APIs, guarded) |
| 4 | `light`, `worldgen` | anywhere; pure |
| 5 | `sim`, `input`, `audio` | sim worker, main thread, audio worklet |
| 6 | `render`, `ui` | render worker, main thread |
| 7 | `apps/web`, `apps/collector` | page, Cloudflare |

`core` to `worldgen` must run unchanged in a browser page, a worker, Node (tests) and
the Workers runtime (later servers): standard web APIs only, no DOM, no Node built-ins.

## 3. Determinism rules (links must keep working)

These apply to `rng`, `noise`, `ringspec`, `light`, `worldgen` and anything else whose
output decides where things are.

1. **Only exact arithmetic.** `+ - * /`, `Math.sqrt`, `Math.floor/ceil/round/trunc`,
   `Math.abs/min/max`, `Math.fround`, `Math.imul`, integer bit operations. These are
   exactly specified by IEEE 754 and ECMAScript. `Math.sin`, `cos`, `exp`, `log`, `pow`,
   `atan2` and friends are **not** exactly specified and can differ between engines, so
   they are banned in these packages; use `@arcward/detmath`. A lint rule enforces it.
2. **Integer lattice, not float positions.** Noise and placement hash integer lattice
   coordinates. Positions are an integer tile index plus a local float offset (section 4).
3. **Seeds are 64-bit.** A `Seed` is a `bigint` in `[0, 2^64)`. BigInt is used only to
   derive seeds (once per ring, province or tile), never per sample. Per-sample hashing
   uses 32-bit integers with `Math.imul`.
4. **No iteration order surprises.** No `Object.keys` order, `Map` order or `Set` order
   decides output; sort explicitly.
5. **Versioned.** `GEN_VERSION` in `core` is part of every ring key. Golden tests fix
   output per version. Changing generator output means a new version (07); before public
   release the version is `1-dev` and may change freely, but golden files must be
   updated in the same PR, with a line saying why.
6. **GPU is for looks only.** Shaders may approximate the world for drawing (the sky
   pass does). Anything gameplay reads (height under the player, what is where) comes
   from the CPU functions.

## 4. Coordinates, units and tiles

- Units: metres, seconds, radians, kilograms. Game time is seconds since the ring epoch, `f64`.
- **Ring coordinates:** `s` along the ring in the spin direction, wrapping at the
  circumference `C`; `u` across, 0 on the centre line, rim walls at `±W/2`; `h` height
  above the foundation datum (outward is down, so `h` increases toward the axis).
- **Circumference is quantised.** `C` is a whole multiple of `CIRC_QUANTUM_M = 262144`
  (2^18 m, the size of the largest terrain tile). `ringspec` rounds the radius so this
  holds. Every tile level then fits a whole number of times round the ring, so wrapping
  is exact (seamless-ring rule 5 in 03).
- **Tiles.** Level `L` tile edge = `TILE_BASE_M * 2^L` with `TILE_BASE_M = 64`, for
  `L = 0..12` (64 m to 262 km). A tile has `TILE_QUADS = 64` quads per edge, so level 0
  samples every metre. Tile indices: `ts` in `[0, C / edge)`, wrapping; `tu` covering
  `[-W/2, W/2]`, not wrapping.
- **Positions in code:** `RingPos { ts0: number; s: number; u: number; h: number }` where
  `ts0` is the integer level-0 tile index and `s` the offset inside it in metres
  (0 to 64). `u` and `h` are plain metres (`|u|` fits a float64 exactly enough even on a
  great ring). Helpers in `core` convert to and from absolute `s`.
- **Wrapped differences.** Raw `s` values are never subtracted. All differences go
  through `core`'s `deltaS(a, b, circumferenceM)`, which takes the short way round (21
  precision rule 3).
- **Floating origin.** The render worker keeps an origin near the camera and rebases it
  when the camera is more than 1 km away. Tile vertices are relative to their own
  corner, so a rebase changes one float64-computed offset per tile, not vertices (21
  rule 4). Near tiles are placed on the exact cylinder with a curvature term in the
  vertex shader (04).
- **Sky in angles.** The sky pass's ray-to-ring set-up (camera angle round the ring,
  height, offset across) is computed in float64 on the CPU each frame; the shader works
  only with angles and ratios relative to the camera (21 rule 5).

## 5. Contracts (`@arcward/core`)

Task `core-contracts` writes these as TypeScript in `packages/core/src/`, one file per
concept, exactly as named here unless it finds a real problem (then it says so in its
PR). Sketches, not final code:

```ts
// ids.ts
export const GEN_VERSION = '1-dev';
export type Seed = bigint;                       // [0, 2^64)
export type ThreadId = 'main' | 'render' | 'sim' | `gen${number}` | 'audio';
export type Quality = 'low' | 'high';

// ring-spec.ts
export type RingClass = 'great' | 'orbital' | 'small' | 'bishop' | 'tuned';
export type StarClass = 'yellow' | 'orange' | 'red' | 'white' | 'binary';
export interface ShadowPlates { count: number; plateRadiusM: number; angularLength: number; periodS: number; phase: number; }
export interface OrbitalLight { tiltRad: number; dayLengthS: number; phase: number; }
export interface ArtificialLight { kind: 'axis-line' | 'track-sun'; dayLengthS: number; phase: number; condition: number; }
export type LightScheme =
  | { kind: 'squares'; plates: ShadowPlates }
  | { kind: 'orbital'; orbit: OrbitalLight }
  | { kind: 'artificial'; artificial: ArtificialLight };
export interface RingSpec {
  gen: string; name: string; seed: Seed;
  ringClass: RingClass; radiusM: number; widthM: number; circumferenceM: number; // C % 262144 === 0
  gravityG: number; spinMps: number; rotationS: number;
  star: { starClass: StarClass; luminositySun: number; colorRGB: [number, number, number]; angularRadiusRad: number };
  light: LightScheme;
  oceanFraction: number; atmosphere: { density: number; tintRGB: [number, number, number]; haze: number };
  condition: 'pristine' | 'weathered' | 'failing' | 'wrecked';
  rimWallHeightM: number;
}
export type RingOverrides = Partial<{ ringClass: RingClass; radiusM: number; widthM: number; light: LightScheme['kind'];
  dayLengthS: number; gravityG: number; oceanFraction: number; starClass: StarClass }>;
export type RingKey = string;                    // `${gen}:${hex(seed)}:${hash(overrides)}`

// coords.ts
export const TILE_BASE_M = 64, TILE_QUADS = 64, TILE_LEVELS = 13, CIRC_QUANTUM_M = 262144;
export interface RingPos { ts0: number; s: number; u: number; h: number }
export function deltaS(a: number, b: number, circumferenceM: number): number; // shortest signed b - a
export interface TileKey { level: number; ts: number; tu: number }
export interface Orientation { yaw: number; pitch: number; roll: number } // radians, local frame

// worldgen.ts
export interface TileData {           // produced by worldgen, consumed by render
  key: TileKey; ringKey: RingKey;
  heights: Float32Array;              // (TILE_QUADS + 3)^2: one border sample each side for normals
  material: Uint8Array;               // (TILE_QUADS + 1)^2, material ids from content
  minH: number; maxH: number;
}
export interface OverviewData {       // whole-ring low-detail map for the sky pass
  ringKey: RingKey; width: number; height: number;   // width along s, height across u
  albedo: Uint8Array;                 // RGBA8, A = water mask
  heights: Float32Array;              // metres
}

export interface Ground {             // the terrain service seam (21): height field now, volumes later
  heightAt(ts0: number, s: number, u: number): number;
  sweepCapsule(from: RingPos, to: RingPos, radiusM: number, heightM: number): { pos: RingPos; hitNormal?: [number, number, number] };
}

// light.ts
export interface LightSample { sunDirLocal: [number, number, number]; sunVisible: number; skyLight: number; }

// address.ts
export interface WorldAddress {
  ring: string; sector?: string; x?: number; y?: number;
  t?: number; look?: [number, number]; alt?: number; gen?: string; overrides: RingOverrides; flags: string[];
}

// obs.ts
export interface ObsContext { build: string; gen: string; address: string; quality: Quality; gpu: string; session: string; }
export type ObsRecord =
  | { k: 'span'; n: string; th: ThreadId; t0: number; d: number }
  | { k: 'hist'; n: string; th: ThreadId; t: number; count: number; p50: number; p95: number; p99: number; max: number }
  | { k: 'count'; n: string; th: ThreadId; t: number; v: number }
  | { k: 'event'; n: string; th: ThreadId; t: number; d?: Record<string, unknown> }
  | { k: 'error'; th: ThreadId; t: number; msg: string; stack?: string; src?: string; d?: Record<string, unknown> };
export interface ObsBatch { v: 1; ctx: ObsContext; records: ObsRecord[] }

// render-pass.ts  (lets sky, terrain and atmosphere be built in parallel)
export interface FrameContext {
  device: GPUDevice; encoder: GPUCommandEncoder; colorView: GPUTextureView; depthView: GPUTextureView;
  frameUniforms: GPUBuffer;           // layout in frame-uniforms.ts
  view: ViewSnapshot; ring: RingSpec; timeS: number; quality: Quality;
}
export interface RenderPass {
  readonly name: string; readonly order: number;   // sky 100, terrain 200, trees 220, groundcover 240, atmosphere 300, debug 900
  init(device: GPUDevice, ring: RingSpec): Promise<void>;
  encode(ctx: FrameContext): void;
  setRing(ring: RingSpec): void;
  destroy(): void;
}

// plants.ts
export const PLANT_TILE_LEVEL = 2, PLANT_INSTANCE_FLOATS = 8, TREE_VARIANTS = 4;
export const PLANT_FIELD = { ds: 0, du: 1, h: 2, yaw: 3, scale: 4, species: 5, variant: 6, tint: 7 } as const;
export interface PlantTile { key: TileKey; ringKey: RingKey; count: number; instances: Float32Array; }
export interface TreeMesh {
  species: number; variant: number;
  positions: Float32Array; normals: Float32Array; attrs: Float32Array; indices: Uint32Array;
  lods: readonly [{ first: number; count: number }, { first: number; count: number }];
  heightM: number; radiusM: number;
}
export type PlantJob =
  | { kind: 'genPlants'; ringKey: RingKey; key: TileKey }
  | { kind: 'genTreeMesh'; ringKey: RingKey; species: number; variant: number };
export type PlantJobResult =
  | { kind: 'plants'; data: PlantTile }
  | { kind: 'treeMesh'; data: TreeMesh };
```

Also in `core`, each in its own file:

- `messages.ts`: every message between threads (section 6), as a discriminated union on
  `type`, each with `v: 1`.
- `layouts/input-snapshot.ts` and `layouts/view-snapshot.ts`: byte layouts of the shared
  buffers (section 6), as offset constants plus a pure read and write function.
- `frame-uniforms.ts`: the one uniform block every pass can read (camera, time, sun,
  ring radius and width, exposure), as WGSL text and matching byte offsets.
- `flags.ts`: `parseFlags(search: string): ReadonlySet<string>`.
- `budgets.ts`: the frame budgets in milliseconds, so tests and the overlay use one source.

Contract changes after `core-contracts` merges go in their own small PR labelled
`contract`, one at a time (09).

As built (task `core-contracts`), the code in `packages/core/src/` is the reference; it
differs from the sketches above in small ways: `Orientation` has no roll; `FrameContext`
also carries the floating `origin`, `width` and `height`; `OverviewData` carries `rows`;
`RenderPassFactory` is what each pass file default-exports; `WorkerScope` and a narrow
`TransferItem` let worker code and the collector type-check without the WebWorker library.

## 6. Threads and messages in M1

```
 main thread ───────────────┐  owns DOM, input, UI overlay, URL, obs hub
   │ transferControlToOffscreen
   ▼
 render worker ◀── view snapshot (SAB) ── sim worker ◀── input snapshot (SAB) ── main
   │  job pool ports                         │ calls worldgen directly for ground height
   ▼                                          ▼
 worldgen workers ×N  (N = clamp(hardwareConcurrency - 3, 1, 6))
 every thread ── obs port ──▶ main (obs hub) ──▶ /_/obs on the collector
```

- **Set-up.** `apps/web` creates every `MessageChannel` once and hands the ends out in
  `init` messages. After that, threads talk directly; main relays nothing except obs.
- **Shared buffers** (only if `crossOriginIsolated`; otherwise the same layout in a
  plain `ArrayBuffer` posted each tick, behind the same reader API):
  - `InputSnapshot`: one writer (main), read by sim. Fields: `seq` (Int32, seqlock),
    `timeMs` (f64), `buttons` (u32 bit mask, bits named in the layout file), `moveX`,
    `moveY` (f32, -1..1), `lookAccumX`, `lookAccumY`, `wheelAccum` (f64, ever-increasing
    pointer and wheel totals, so the reader takes differences and nothing is reset
    across threads; the wheel sets fly speed).
  - `ViewSnapshot`: one writer (sim), read by render (and main for the URL). Fields:
    `seq`, `tick` (u32), `timeS` (f64), position `ts0, s, u, h` (f64, never f32: 21
    precision rule 1), previous tick's position (for interpolation), orientation
    `yaw, pitch` (f32), `lookConsumedX`, `lookConsumedY` (f64: the input look totals
    already folded into `yaw` and `pitch`, written in the same seqlock update),
    `fovRad` (f32), `mode` (u32: walk or fly).
  - Camera look is applied in the render worker straight from `InputSnapshot`, so the
    view turns with no tick of delay (T3 in 14; 21): render applies only
    `lookAccum - lookConsumed` on top of the sim's `yaw` and `pitch`. Sim still owns
    the authoritative heading for movement.
  - Seqlock: the writer sets `seq` odd, writes, sets it even (with `Atomics.store`);
    the reader retries if `seq` was odd or changed. Nobody ever blocks on the main thread.
- **Messages** (`core/messages.ts`), by channel:
  - main → render: `init { canvas, quality, flags, ports }`, `resize { w, h, dpr }`,
    `setRing { spec }`, `setQuality`.
  - main → sim: `init { flags, ports }`, `setRing { spec, spawn: RingPos }`,
    `setTimeScale { x }`, `setTime { timeS }`, `teleport { pos, look }`, `setMode`.
  - sim → main: `view { pos, look, timeS }` at most twice a second, for the URL and HUD;
    `survey { kind: 'ground' | 'arch' | 'sky', sector?, material?, distanceM? }` in
    answer to the survey input.
  - render → worldgen (via the transport job pool, which carries the job number,
    priority, cancellation and failure in its own envelope): job payloads
    `GenJob = { kind: 'genTile', ringKey, key } | { kind: 'genOverview', ringKey, width,
    height, rows: [start, end] }` (the pool splits an overview by rows), results
    `GenResult = { kind: 'tile', data: TileData } | { kind: 'overview', data:
    OverviewData }` with typed arrays in the transfer list (no copies), and
    `setRing { spec }` sent to every worker with `broadcast()`.
  - every thread → main: `obs { batch }` on its obs port.
- **Render worker frame.** `requestAnimationFrame` inside the worker (Chrome supports it
  on dedicated workers). Read the view snapshot, pick tiles, request missing ones,
  upload finished ones (bounded bytes per frame), encode passes in `order`, submit.
- **Sim tick.** 60 Hz fixed step with an accumulator, driven by a timer in the sim
  worker. Walking samples `worldgen.heightAt` for the ground under the player: the same
  pure function the tiles come from, so you stand on what you see.

Open point T1 in 14 (sim and render in one worker or two) is taken as **two** for M1,
and measured by the benchmark (section 13).

## 7. World generation in M1

`@arcward/worldgen` exposes pure functions. Everything takes a `RingContext` built once
per ring (derived seeds, province table, noise parameters):

```ts
export function ringContext(spec: RingSpec): RingContext;
export function heightAt(ctx: RingContext, ts0: number, s: number, u: number): number;   // full detail
export function sampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample; // arch/overview
export function generateTile(ctx: RingContext, key: TileKey): TileData;
export function generateOverview(ctx: RingContext, width: number, height: number): OverviewData;
export function raycastGround(ctx: RingContext, from: RingPos, dir: [number, number, number], maxDistM: number):
  { hit: boolean; pos: RingPos; distM: number; material: number };   // for the survey pointer and the controller
```

Worldgen will later also produce a notability score and a ranked feature list per
sector (20). That is not M1: the M1 survey pointer reports the sector name and material.

The terrain service seam: the player controller asks a `Ground` (from `core`) for
heights and sweeps, never worldgen directly, so dug volumes (10) can slot in behind it.

- **Layers in M1** (03 "variety inside one ring", the first four only):
  1. builder layout: ocean and land bands from very low-frequency periodic noise,
     symmetric about the centre line with a seeded skew;
  2. provinces: a ring-wide jittered grid partition, each with a height style and palette
     from `content` (a handful, enough to tell apart);
  3. distance from the rim: rising spill mountains near `±W/2`;
  4. local terrain: fractal (fbm plus ridged) noise, octaves chosen by tile level so a
     tile of level `L` stops at detail it can show, and finer detail only adds (03 rule 3).
- **Materials** in M1 are a few ids (`water, sand, grass, rock, snow, foundation`) from
  height and slope; their colours come from `content`.
- **Seams** are tested, not assumed: neighbouring tiles share edge samples exactly,
  including the pair either side of `ts = 0`; coarse levels agree with fine ones within
  the amplitude of the omitted octaves.
- **Budgets** (worker, low-end laptop): one tile under 4 ms; overview of 8192 × 64 under
  300 ms split over the pool; `heightAt` under 5 µs.

### Plants (M1.5, straight after M1)

Paul wants trees and ground cover in the first prototype people walk in (decision
`2026-12-08-trees-in-first-prototype`); with M1's scope frozen (decision
`2026-12-08-rr6-m1-scope-and-contracts`) they are scheduled as the first part of
M1.5. The design is kept here because the tasks are already written. Contracts are in task
`contract-plants` (`PlantTile`, `TreeMesh`, plant jobs).

- **Species** are a small hand-written set in `content/life/plant-species/`, one file
  each (`content-plant-species`); the generated tree of life replaces them in M3.
- **Placement** (`worldgen-plants`): per 256 m tile, a jittered 4 m grid of candidates
  accepted against a seeded density field (province, material, slope, altitude, water,
  clearing noise). Instances are sorted by a rank hash, so any prefix is an evenly
  thinned subset: far levels of detail draw fewer trees and none of them move.
- **Shapes** (`worldgen-tree-shapes`): four variants per species grown by recursive
  branching, with a full and a simplified level in one buffer, made on demand in the
  worldgen pool.
- **Budgets:** one tile placed under 2 ms; one variant grown under 20 ms.
- Known gap, left for after the M1 review: plant cover is not yet in the overview, so
  forest colour stops at 3 km and does not show on the arch.

## 8. Rendering in M1

`@arcward/render` runs in the render worker. Folders: `device/` (adapter, device, loss
recovery, timestamp queries), `frame/` (loop, uniforms, pass ordering, resize),
`sky/`, `terrain/`, `atmosphere/`, `debug/`. Passes implement `RenderPass` from `core`
and are found by `import.meta.glob('./*/pass.ts')`, so adding a pass edits no list.

- **Targets:** `rgba16float` HDR colour, `depth32float` with reversed Z (clear 0,
  compare `greater`), then a tone-map pass to the canvas format.
- **Sky (order 100):** full-screen triangle. Per pixel: ray against the ring's inner
  cylinder (two-sided band of width `W`) and the shadow-plate ring; colour at the hit from
  the overview textures with day or night from the light uniforms; star disc with limb
  darkening; rim walls analytically; a starfield; a thin flat-slab haze. Writes no depth.
- **Terrain (order 200):** CDLOD-style quadtree over `(s, u)` around the camera, levels
  0 to 12. Each visible tile is one instanced draw of a shared 65 × 65 grid; heights come
  from a `r32float` texture array (one layer per resident tile, a fixed pool sized by
  quality, least recently used eviction). Vertex shader: camera-relative cylinder
  placement and morphing between levels; skirts on tile edges. Lighting from the
  frame uniforms. Missing tiles fall back to their parent, so nothing is ever a hole.
- **Atmosphere (order 300):** aerial perspective over terrain from depth, matched to the
  sky pass haze so terrain fades into the arch with no seam.
- **Trees (order 220, M1.5)** (`render-trees`): instanced full meshes to 120 m, simplified
  meshes to 500 m, impostor quads from a per-ring atlas to 3 km, cross-faded by
  dithered alpha; lit like terrain; write depth so the atmosphere hazes them.
- **Ground cover (order 240, M1.5)** (`render-ground-cover`): one draw of blade clumps in
  world-anchored cells around the camera, placed in the vertex shader from the terrain
  textures. Decoration only.
- **Uploads:** at most `uploadBytesPerFrame` (quality setting) of tile data per frame.
- **Timing:** WebGPU timestamp queries per pass where `timestamp-query` exists, reported
  through `obs` as GPU time histograms.

## 9. Day and night in M1

`@arcward/light` is pure and is used by sim (the clock, the HUD) and render (to fill
uniforms). The sky shader repeats the same formulas in WGSL to colour any point on the
arch; a test compares CPU and the shader's formula on sample points (the WGSL source
is kept beside a TypeScript mirror for this).

```ts
export function lightAt(spec: RingSpec, absS: number, u: number, timeS: number): LightSample;
export function lightUniforms(spec: RingSpec, timeS: number, out: Float32Array): void; // packs the light part of frame uniforms
export function dayLengthS(spec: RingSpec): number;
export function timeForDayFraction(spec: RingSpec, absS: number, fraction: number): number; // for ?t=
```

Shadow squares: `count` plates on a radius inside the ring, each covering
`angularLength` of the circle, moving at `2π / periodS`; a place is in shadow when a
plate covers the star as seen from it, with a penumbra from the star's angular radius.
Orbital: the ring turns once per day, the star direction is rotated by the spin plus
axial tilt. Artificial (decided for M1, task `light-artificial`): an axis line whose
brightness cycles, or a sun on a track along the axis, with flicker and dead segments
from the ring's condition.

## 10. Telemetry and the collector

**Client (`@arcward/obs`).** Telemetry is on by default, with a first-run notice and an
off switch (`docs/design/32`). API as in 08 (`span`, `count`, `event`, `error`), plus
`hist(name)` for per-frame timings, kept as fixed-bucket histograms in typed arrays (no
allocation per frame) and flushed every 5 s as `hist` records. Each thread has its own
buffer and flushes over its obs port; main is the hub that also runs
`ReportingObserver` (all types, `buffered: true`), `PerformanceObserver` (long animation
frames, long tasks, event timing, resource, navigation), `error` and
`unhandledrejection`, and `measureUserAgentSpecificMemory()` when isolated. The hub
sends to `/_/obs` with `fetch(..., { keepalive: true })` every 10 s and with
`navigator.sendBeacon` on `pagehide`. Errors are never sampled; spans are sampled at
1 in 60 frames by default. Sinks in dev also print grouped console output and write User
Timing marks.

**Collector (`apps/collector`).** One Cloudflare Worker that serves the game and receives
telemetry.

- Static assets from the Vite build via Workers static assets, with
  `run_worker_first: true` so the Worker sets headers on every response:

  ```
  Cross-Origin-Opener-Policy: same-origin; report-to="default"
  Cross-Origin-Embedder-Policy: require-corp; report-to="default"
  Cross-Origin-Resource-Policy: same-origin
  Reporting-Endpoints: default="<origin>/_/reports"
  Document-Policy: include-js-call-stacks-in-crash-reports   (verify name in task)
  ```

  During roll-out the two isolation headers can be sent in their `-Report-Only` forms
  behind a variable in `wrangler.jsonc`.
- **Telemetry opt-out reaches the browser's own reports too.** Turning telemetry off
  (setting or `?telemetry=off`) sets a first-party cookie `arcward_telemetry=off`. When
  the Worker sees it, or a `Sec-GPC: 1` header (Global Privacy Control counts as opting
  out, `docs/design/32`), it leaves out `Reporting-Endpoints`, `Document-Policy` and the
  `report-to` parameters, so the browser sends no crash or policy reports for that
  document. Reporting configuration is fixed per document, so changing the setting
  reloads the page. The collector also drops any report that arrives with the cookie.
- `/r/*` and `/` serve `index.html` (the game reads the address itself).
- `POST /_/reports`: Reporting API deliveries (`application/reports+json`): crashes,
  deprecations, interventions, COOP/COEP violations.
- `POST /_/obs`: `ObsBatch` JSON, at most 64 KB, validated, rate-limited per session.
- `GET /_/health`.
- Storage: D1 database `arcward_obs` (and a separate `arcward_obs_preview` for preview
  deployments) with tables `reports` (browser reports), `errors` (fingerprinted: hash of
  message plus top frames), `events`, and in dev also `spans`, `hists` and `counts`; in
  production numeric `hist` and `count` records go to Workers Analytics Engine instead,
  tagged by kind. Schema lives in `apps/collector/migrations/`, one file per migration,
  named by date.
- Source maps uploaded at deploy, never served; stacks resolved in the collector
  (can follow M1; listed as a task).
- **Local:** the Vite dev server runs this same Worker in the local Workers runtime
  through the Cloudflare Vite plugin, with D1 as a local SQLite file. Workers cannot write
  files, so `.logs/*.jsonl` is produced by `pnpm logs --follow`, which reads the local D1
  file and appends new rows. `pnpm logs errors|reports|slow --since 10m` prints summaries
  for people and agents.

## 11. Tooling

| Job | Tool | Notes |
| --- | --- | --- |
| Packages | pnpm workspaces | Lock file changes only in dependency PRs. |
| Task running | Turborepo | `turbo run check --affected` on PRs; local cache; remote cache later if CI needs it. |
| Types | TypeScript, strict | `tsc --noEmit` per package (no project references, so no hand-kept list); `@webgpu/types`. |
| Format and lint | Biome | One config at the root; formatting is enforced. |
| Unit tests | Vitest | Node for pure packages. Browser tests are `*.browser.test.ts`, run in Chromium through `browserTest()` from `@arcward/testkit`, cross-origin isolated by default (so `SharedArrayBuffer` works) and with WebGPU on. |
| Dev server | Vite + Cloudflare Vite plugin | Native ESM, workers as module workers, collector Worker in the local runtime. |
| Deploy | Wrangler | Preview version per PR, production from `main`. |
| Browser runs | Playwright (Chromium) | Smoke tests, screenshots, benchmarks. WebGPU in headless CI via SwiftShader where it works (checked in `render-core`); otherwise those runs are local and nightly only. |

Root scripts (all defined by `repo-scaffold`, so nobody edits the root later):
`pnpm dev`, `pnpm check` (types, lint, tests, boundaries for affected packages),
`pnpm test <pkg>`, `pnpm wb <pkg>` (open a package workbench), `pnpm bench [scene]`,
`pnpm logs`, `pnpm new:package <name>`, `pnpm golden:update <pkg>`, `pnpm tasks`
(prints the task board from `docs/tasks/`, nothing written to disk).

Workbenches are found by the dev server from `packages/*/workbench/*.html`, so adding
one edits no config.

**CI (GitHub Actions).**

- On every PR (required, target under 2 minutes): install with cache, `pnpm check`
  (affected only), task-file lint, build of `apps/web` if it is affected, preview deploy
  with a link posted to the PR.
- After merge to `main`: full check, deploy to production, benchmark scenes in headless
  Chromium, golden tests across all packages. Failures open an issue.
- Nightly: screenshot comparisons, longer benchmarks.

## 12. Cloudflare setup

Cloudflare builds and deploys from the repository (Workers Builds). There are no
Cloudflare secrets in GitHub and no deploy step in GitHub Actions (Paul, 2026-12-08).

1. **Set-up, through the Cloudflare connector** (task `deploy-pipeline`, wave 2): the
   two D1 databases (`arcward_obs`, `arcward_obs_preview`), the Worker `arcward`, and
   the Workers Builds connection to this repository with root directory
   `apps/collector`. Checked on 2026-12-08: Cloudflare's GitHub app can already read
   the repository, so Paul has nothing to click unless that connection is refused.
2. **Production:** a push to `main` runs the build, applies D1 migrations to
   `arcward_obs`, then `wrangler deploy`.
3. **Previews:** a push to any other branch applies migrations to
   `arcward_obs_preview` and runs `wrangler preview` (Worker Previews), which gives
   the branch its own URL under the same Worker with the preview bindings from the
   `previews` block of `wrangler.jsonc`. Cloudflare posts the URL on the pull request.
   Pull requests from forks are not built.
4. **From wave 2 on** the deployed page is the walking skeleton (task
   `walking-skeleton`), and every task checks its work on its preview URL.
5. Later (not M1): a custom domain once Paul registers one; R2 for large assets served
   through the Worker; Durable Objects for regions.

## 13. Benchmarks and budgets

Benchmark scenes live in `tools/bench/scenes/`, one file per scene: a world address, a
quality level, a scripted camera path and a duration. M1 scenes:

- `great-noon-walk`: great ring, walking 60 s across a province.
- `great-dusk-climb`: great ring, flying from the ground to 40 km at a shadow edge.
- `orbital-sunset-pan`: orbital, slow 360° pan at sunset.
- `small-ring-arch`: small ring, looking up the arch while walking.
- `great-forest-walk` (M1.5): great ring, walking 60 s through dense forest (added by
  `render-trees`).

The runner opens `/r/...?bench=<scene>`, the app runs the path, and `obs` histograms are
collected and compared with `main`. Budgets come from `core/budgets.ts` (08 table:
sim 2 ms, render CPU 3 ms, GPU 8 ms, UI 1 ms, main thread 2 ms).

## 14. How agents work on tasks

1. Pick a task whose dependencies have all merged, and claim it by assigning yourself
   its GitHub issue (decision `2026-12-08-task-tracking.md`). Do not start a task that overlaps an open claim.
2. Read: this plan, the task file, the package `AGENTS.md`, and the design sections the
   task lists.
3. Stay inside the files the task owns. If a contract in `core` must change, stop and
   open a separate `contract` PR first.
4. Build with tests first where the task names tests. Run `pnpm check` and the
   package's workbench.
5. Keep PRs small. Unfinished but safe work can merge behind a flag (`?flags=name`).
6. Add `docs/log/YYYY-MM-DD-<task-id>.md` saying what you did, which tool or model you
   are, what you measured and what is left. Do not edit the task file to mark progress;
   the merged PR is the record.

## 15. Waves and the critical path

Tasks are in `docs/tasks/`, each with `wave` and `depends_on`. Summary:

```
wave 0  repo-scaffold ──▶ core-contracts                     (one agent, back to back)
wave 1  detmath  rng  address  transport  obs-client  content-ring-classes  collector  input
wave 2  contract-gen-jobs (first, by the coordinating thread)
        noise  ringspec  render-core  app-shell  sim-core  ui-overlay  logs-cli  audio-skeleton
        deploy-pipeline
wave 3  walking-skeleton (first)
        worldgen-terrain  light  render-sky  render-terrain  player-controller  bench-harness
wave 4  worldgen-overview  render-atmosphere  survey-pointer  sourcemaps  light-artificial
wave 5  m1-integration  (then Paul's review)

M1.5    contract-plants  content-plant-species  worldgen-tree-shapes  worldgen-plants
        render-ground-cover  render-trees   (and the graphics and water tasks, section 18)
```

**M1's scope is frozen** at these tasks (decision
`2026-12-08-rr6-m1-scope-and-contracts`). New systems go to M1.5 unless Paul swaps
something out. Before each wave opens, the coordinating thread re-reads that wave's
task files against the code that actually merged and fixes names and signatures that
drifted; breaking changes to `core` happen only in that window, with the whole
workspace type-checked. Additive contract changes merge at any time.

**Critical path.** Three chains; a slip on any delays M1:

- Rendering: `repo-scaffold → core-contracts → transport → render-core → render-terrain
  → render-atmosphere → m1-integration`, with `render-sky` beside `render-terrain`
  (also critical: the arch is the point of M1). `render-terrain` is the largest task
  (L); it starts on synthetic heights, so it does not wait for world generation.
- Generation: `repo-scaffold → core-contracts → rng → noise → worldgen-terrain →
  worldgen-overview → m1-integration`.
- Running for real: `collector → deploy-pipeline → walking-skeleton`, which also needs
  `app-shell`, `render-core` and `sim-core`. From the skeleton on, every task switches
  its work on in the deployed page behind a flag, so `m1-integration` is only the
  removal of flags (decision `2026-12-08-rr5-early-skeleton-and-deploy`).

The sky, the player controller and the survey pointer each have a workbench or
stand-in so they can be built before real terrain exists, and meet it in the skeleton.

With enough agents, wave 1 is eight tasks running at once, and at no point after wave 0
do fewer than four tasks wait to be picked up.

## 16. Open points for Paul

- **P1. Where tasks are tracked. Decided by Paul (decision `2026-12-08-task-tracking.md`):** the task files in `docs/tasks/` are the
  specification (reviewed here, in a PR), and when you approve, each becomes a GitHub
  issue that links its file; agents claim by assigning the issue.
- **P2. Two workers for sim and render** (T1 in 14). Decided by Paul: two, measured
  (decision `2026-12-08-sim-and-render-workers.md`).
- **P3. Tooling** above (pnpm, Turborepo, Biome, Vitest, Vite, Playwright, Wrangler).
  Accepted by Paul (decision `2026-12-08-build-tooling.md`).
- **P4. Artificial light in M1.** Decided by Paul: built in M1 (decision
  `2026-12-08-artificial-light-in-m1.md`, task `light-artificial`).
- **P5. Generator version** stays `1-dev` until public release; golden tests still run.
  Decided by Paul (decision `2026-12-08-generator-version-dev.md`).

## 17. Systems still being designed

Paul approved more design sections (2026-12-08): core loop, player movement and camera,
multiplayer, weather and water, streaming and level of detail, audio, input, survival,
lore, leaving the ring, accessibility, onboarding and telemetry privacy. They are being
written in parallel. This plan leaves room for them:

- M1's player movement (`sim-core`), input (`input`), streaming (`render-terrain`) and
  audio (`audio-skeleton`) are the **minimum needed to stand on the ring**, built behind
  the contracts above so the designed versions replace them without touching other packages.
- When a design section lands, its tasks are added as new files in `docs/tasks/`
  (one per task, same format), with the milestone they belong to. Nothing here needs
  renumbering, because task ids are names, not numbers.
- If a new section changes a contract in section 5, that change is one `contract` PR,
  made before its tasks start.

## 18. After M1 (to be broken into tasks when M1 is reviewed)

- **Explore loop** (decisions `2026-12-08-first-person-camera` and
  `2026-12-08-explore-reward-survey-and-travel`, PR 8): first person only, so no player
  model; worldgen notability score and ranked features per sector, deterministic
  placement of survey upgrades and transit stations; sim atlas component and discovery
  events; atlas and waypoint UI.
  **Broken into tasks 2026-12-08 as M1.6 "Something to find"** (log
  `2026-12-08-explore-loop-tasks`): `contract-explore`, `address-feature-names`,
  `worldgen-notable-features`, `sim-atlas`, `app-atlas-store`, `ui-atlas-and-waypoints`,
  `app-sector-link-landing`. Survey upgrades and transit stations wait for builders'
  sites and 13.
- **M1.5 "It looks right"** (decision `2026-12-08-rr6-m1-scope-and-contracts`), straight
  after M1, in this order unless Paul reorders it: trees and ground cover (six tasks
  already written, section 7); the graphics uplift (design 33 and 34, from the
  graphics thread); water (35); open-ended ring classes in the address and ring spec (already true
  as built: see log `2026-12-08-explore-loop-tasks`, no task needed).
- **M2 Digging:** editable volume near the player, smooth meshing with materials,
  sparse per-chunk edits, foundation depth (10).
- **M3 Living world:** generated species from the tree of life in place of M1's
  hand-written set, plant cover in the overview and on the arch, ecology grid, first
  creatures (12).
- **M4 Travel and regions:** fast travel (13), Durable Object regions, saved changes,
  `/w/` links.
- **M5 Survival:** inventory, crafting, hunger, building parts.

## 19. The visual quality bar

Paul's requirement (decision `2026-12-08-visual-quality-bar`): the graphics have to be
incredible, in the class of No Man's Sky, because Arcward is a universe people should
love walking around. It applies to every task that changes what is on screen, in every
milestone, not only to the rendering tasks.

- **Target:** `docs/design/33-visual-target.md` (ten pillars, each with a check, art
  direction and seven reference views). **How:** `docs/design/34-rendering-pipeline.md`
  (the M1.5 frame, targets, techniques, tiers and per-pass GPU budgets).
- **Tiers** (decision `2026-12-08-visual-quality-tiers`, Paul): the full look on a
  mid-range gaming GPU at 1440p and 60 fps; the same art scaled on integrated-GPU
  laptops at 60 fps with a lower internal resolution, upscaled. M1's budgets in
  `core/budgets.ts` are the laptop tier; the hero tier gets 12 ms of GPU (decision
  `2026-12-08-hero-gpu-budget`, proposed).
- **Surfaces** (decision `2026-12-08-hybrid-surface-textures`, Paul): a small scanned CC0
  detail library, colour always from generation.
- **M1 is not reopened.** M1 keeps its frozen scope and simple shading; it already
  builds the right base (HDR target, reversed-Z depth, flat-slab atmosphere, passes by
  folder). The bar is reached in M1.5 by these tasks, after the plant tasks:

```
M1.5  contract-render-hifi  render-hifi-integration
      assets-surface-library                                  (wave 5)
      render-taa  render-post  render-shadows  render-atmosphere-hifi
      bench-reference-views                                   (wave 6)
      render-clouds  render-reflections  render-ambient
      render-surface-materials  render-vegetation-look        (wave 7)
      render-water (from 35)
```

- **Proof:** `demos/proof-of-look/` is a working WebGPU scene that shows most of 34 in a
  browser (atmosphere, arch, volumetric clouds, GPU-scattered forest, grass, shadows,
  water reflections, filmic post). Agents should read it before a rendering task; its
  shaders are the reference implementations named in the task files. It is a proof,
  not engine code: do not import from it.
- **How visual work is accepted:** before and after screenshots of the reference views
  in the pull request (software-rendered in CI, full resolution on a real GPU with
  `pnpm bench --gpu-check`), within the per-pass budgets of 34 at both tiers. AGENTS.md
  rule 11.
