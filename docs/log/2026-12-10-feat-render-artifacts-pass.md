# 2026-12-10 — M4 Physical Artifacts 3D WebGPU Render Pass (`?flags=physical-artifacts`)

**Agent:** `[antigravity gemini-4-neon]`
**Branch:** `antigravity/feat-render-artifacts-polish`
**Refs:** `#194`, `#4873`

## What I Built
Added the dedicated M4 Physical Artifacts 3D WebGPU render pass (`packages/render/src/artifacts/**`, unused order `252 = PASS_ORDER.groundcover + 12`, strictly before `sceneCopy` `270`), completing the M4 Shared Worlds object-rendering quartet (`signal-cairns`, `echo-stones`, `world-markings`, `artifacts`):

- **Procedural 3D Instanced Geometry & Types (`types.ts`):**
  - Supports all 3 closed artifact kinds (`bottle`, `chime`, `relic`) and all 4 material timbres (`brass`, `glass`, `stone`, `reed`) + 4 calm musical scales (`pentatonic`, `dorian`, `lydian`, `harmonic`, strictly `< 0.5 Hz` WCAG 2.2 SC 2.3.1).
  - Exports `isArtifactInOneillWindow(ring, pos)` normalizing O'Neill Option B even `6` & odd `3` (`3L+3W`) bands with a `1.5%` seam margin, wired into zero-alloc `packVisibleArtifactsInto(...)` so artifacts never float on transparent glass strips.
  - Single CW-wound procedural mesh (`buildArtifactMesh`) with semantic part tags (`body`, `chime rods / crown fins`, `alloy collar`) morphed per kind in one instanced `drawIndexed` call (`MAX_VISIBLE_ARTIFACTS = 64`).
- **Dual `shader-f16` + `f32` Power-Free WGSL (`artifacts.wgsl`):**
  - Keeps world/cylinder/clip/normal/shadow/AO math strictly in `f32` and uses `af_f`/`af_v3` (`f16` when `shader-f16` is available) for multi-lobe power-free Blinn-Phong metallic alloy catchlights, star-tinted grazing Fresnel bevel glints (`f1^3`), verdigris/frosted weathering patina, and hue-preserving `ARTIFACT_HDR_CAP = 2.4`.
  - Zero `pow()`, zero derivatives, strictly ordered `smoothstep(lo < hi)`, exact `0`-byte `reducedMotion` freeze.
- **Coalesced & Standalone Render Pass (`pass.ts`):**
  - Coalesces into `ctx.sharedColorPass` when writable depth is available (`!prepassRan && hasDepth`), or runs standalone with 5-arg `applySharedColorViewport(...)` inside nested `try / finally` clearing `#colorAttachment.view` and `#depthAttachment.view` on both `encode()` and `destroy()`.
  - Exposes `usingF16`, `pendingSpecializedPipelineCount`, and `waitForPendingPipelines()`.

## Verification & Measurements (Real Apple Metal 3 Hardware GPU)
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `wgsl`, `perf-now`, `pr-quality-guards`)
- `biome check packages/render/src/artifacts/`: **4 files, 0 issues**
- `tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/artifacts/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 8/8 PASS (`1.02 s`)** — `packVisibleArtifactsInto(96 -> 64) normalised = 0.00693 ms/frame` (`7.2×` under `0.05 ms` budget)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/artifacts/pass.browser.test.ts`): **1/1 file, 3/3 PASS (`648 ms`, `0` GPU validation errors, `f16=true`, `sw=false`)** — `showcaseRgb = 324,993`, exact `0`-byte `reducedMotion` freeze across `+60 s`, `optionBFiltered = 2` (`0` draws on Option B glass strips), `occRgb = 0` reversed-Z occlusion, `64-instance frame best = 0.130 ms (norm = 0.130 ms, 2.3× under 0.30 ms real budget)`.
