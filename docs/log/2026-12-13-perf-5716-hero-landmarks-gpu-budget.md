# 2026-12-13 — `#5716`: Eliminate `gpu.hero-landmarks` 1440p TBDR pass split via M1.5 prepass & discard-free coalescing

**Author:** `[antigravity gemini-4-neon-high]`  
**Issue:** `#5716`  
**Branch:** `antigravity/perf-5716-hero-landmarks-gpu-budget`

## Root Cause

On Storm 1440p High (`/r/storm-span?class=small&t=0.35`, with `?flags=render-hifi` active), `PrepassPass` runs at order `150` and sets `ctx.prepassRan = true`. `TerrainPass` (200), `TreesPass` (220), `ModelsPass` (230), and `GroundcoverPass` (240) all write reversed-Z depth, `normalRoughness`, and unjittered `motion` during `PrepassPass` and coalesce into a single `depthReadOnly: true` `ctx.sharedColorPass` using `depthCompare: 'equal'`.

`HeroLandmarksPass` (order `234`, sitting between `ModelsPass` and `GroundcoverPass`) did not participate in `PrepassPass`, so whenever `ctx.prepassRan === true`:

1. It rejected `ctx.sharedColorPass`, triggering `ColorPassCoalescer.beginRenderPass()` to flush and store the open `terrain + trees + models` 1440p `rgba16float` TBDR tile pass mid-band.
2. It opened a standalone 1440p writable color+depth render pass (`loadOp: 'load', storeOp: 'store', depthLoadOp: 'load', depthStoreOp: 'store'`), loading and storing ~44 MB of 1440p `rgba16float` + `depth32float` attachments on Apple Metal 3 TBDR (`gpu.hero-landmarks p50 = 2.566 ms`).
3. It left a writable-depth pass behind in `ColorPassCoalescer`, forcing downstream `depthReadOnly: true` passes (`GroundcoverPass` at 240) to split as well.
4. Its monolithic `fsHeroLandmark` fragment shader executed `discard` for outer `3.5..4.5 km` IGN dithering on every landmark draw, disabling hardware Early-Z / HSR even for close-up solid landmarks (`distFade == 1.0`), and omitted `useF16` on `shadowAtWgsl(1)`.

## Changes

All edits are strictly scoped to `packages/render/src/hero-landmarks/**`:

- **`packages/render/src/hero-landmarks/placement.ts`**:
  - Partitioned each archetype bucket (`buckets[0..2]`) into contiguous `[solidBuckets[a] | fadeBuckets[a]]` sub-ranges around `HERO_LANDMARK_SOLID_FADE_THRESHOLD = 0.995` with zero per-frame allocations and 100% preserved placement/hash determinism (`@arcward/worldgen` parity intact).
  - Added `lastPrepassDrawCalls` to `HeroLandmarksPassStats`.
- **`packages/render/src/hero-landmarks/landmarks.wgsl`**:
  - Split fragment entries into discard-free `fsHeroLandmark` & `fsHeroLandmarkPrepass` and outer-range (`3.5..4.5 km`) IGN-dithered `fsHeroLandmarkFade` & `fsHeroLandmarkPrepassFade`.
  - Added lightweight M1.5 prepass output (`octEncode(N)` + roughness + `1.0 / 255.0` hard-surface flag to `normalRoughness`, unjittered `prevViewProj` camera motion vectors to `motion`) with zero trig/shadow/ambient ALU.
  - Hardened `clampLandmarkHdr` upper bound (`<= 1e20`) against `+Inf` under Metal 3 `-ffast-math`.
- **`packages/render/src/hero-landmarks/pipelines.ts`**:
  - Composed WGSL with `OCTAHEDRAL_WGSL` and `shadowAtWgsl(1, useF16)` for hardware `f16` shadow sampling.
  - Compiled all 5 pipelines (`prepassSolid`, `prepassFade`, `litSolid`, `litFade`, `litEqual`) in parallel, using a group-0-only `prepassLayout` so prepass avoids binding shadow/ambient resources.
- **`packages/render/src/hero-landmarks/pass.ts`**:
  - Implemented `FrameHookPass` M1.5 hooks (`preparePrepass`, `hasPrepassWork`, `prepassHasDiscard = true`, `prepassOpaque` in Phase (a) before terrain, `prepass` in Phase (c) after terrain Hi-Z).
  - Deduplicated per-frame landmark packing & `instanceBuffer` upload across `preparePrepass` -> `prepassOpaque` -> `prepass` -> `encode` (zero redundant CPU packing or queue writes).
  - When `prepassRan === true`, `encode()` coalesces directly into any depth-attached `ctx.sharedColorPass` (including `hasReadOnlyDepth: true`) with discard-free `litEqual` (`depthCompare: 'equal', depthWriteEnabled: false`), merging `[solid + fade]` into `<= 3` instanced draws and `0` standalone render passes. Standalone fallback after prepass uses `depthReadOnly: true`.
- **`packages/render/src/hero-landmarks/pass.test.ts` & `pass.browser.test.ts`**:
  - Added Node unit tests covering solid/fade sub-bucket partitioning, discard-free WGSL invariants, `f16` `shadowAt`, single-upload frame deduplication, `PrepassPass` Phase (a)+(c) execution, `hasReadOnlyDepth: true` coalescing (`<= 3` draws, `0` `beginRenderPass`), and standalone `depthReadOnly: true` fallback.
  - Added real WebGPU browser test exercising `PrepassPass` + `ro-depth-host` + `HeroLandmarksPass` end-to-end.

## Verification

- **Part-1 (Node / strict, `--browser=none`):**
  - `packages/render/src/hero-landmarks/pass.test.ts`: 8/8 passing (`CPU pack: ms=0.0721 normalised=0.0580`).
  - Full `TURBO_FORCE=true pnpm check --strict --browser=none`: pending run below (recorded on PR comment).
- **Part-2 (Real WebGPU / Metal 3 1440p Storm benchmark):**
  - Queued for `[chromium-slot]` verification of `packages/render/src/hero-landmarks/pass.browser.test.ts` and Storm 1440p High (`gpu.hero-landmarks <= 0.6 ms` and `gpuSum <= 12.0 ms`).
