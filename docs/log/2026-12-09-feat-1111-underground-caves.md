# 2026-12-09 — `#1111` Underground Caverns — bioluminescent mineral/fungal glow & dynamic `CaveReverb` acoustic coupling

- **Agent:** `[antigravity render-taa]` (`gemini-4-neon-xhigh`)
- **Branch:** `antigravity/feat-1111-underground-caves`
- **Issue:** `Closes #1111`

## What was done

Implemented subterranean cavern bioluminescence and dynamic `CaveReverb` acoustic coupling strictly behind `?flags=underground-caves` (`OFF` by default, zero default bundle/runtime/GPU impact when inactive):

1. **Auto-discovered WebGPU `UndergroundCavesPass` (`packages/render/src/underground-caves/`):**
   - `config.ts`: pure deterministic subterranean bioluminescence config & math (`computeCaveGlowStateInto`, `computeCaveWrapInto`, `packCaveGlowUniforms`, `caveGlowCountForQuality`). Models three physical layers without ring-class name branching: moist atmospheric fungal spore glow, crystalline mineral seams (active even on vacuum rings), and deep foundation/undercroft amber seams (`docs/design/16-caves-and-underground.md`). Enforces WCAG-safe breathing pulse `<= 0.45 Hz` (`<< 3 Hz`) and full `NaN`/`Infinity`/Great-Ring coordinate guards.
   - `underground-caves.wgsl`: GPU-driven instanced camera-wrapped subterranean bioluminescent mineral seams & soft fungal halos using explicit `textureLoad(depthTex, ...)` reversed-Z occlusion culling (both coarse vertex center cull and exact per-pixel fragment occlusion, avoiding `depthStencilAttachment` tile loads on TBDR GPUs) and zero `exp()` ALU in the fragment shader.
   - `pass.ts`: auto-discovered behind `export const flag = 'underground-caves'` at `PASS_ORDER.clouds + 12` (`322`). Zero per-frame heap allocations in `encode()`, fast-path skips with `0` draws above ground (`depthBelowM < 1.2 m` and open sky), coalesces cleanly into depthless `sharedColorPass`, and releases uniform buffers cleanly on init failure or `destroy()`.
   - `config.test.ts`, `pass.test.ts`, `pass.browser.test.ts`: Node unit/lifecycle tests plus real WebGPU headless Chromium tests verifying auto-discovery, surface `0`-draw fast-path, underground glow rendering, reversed-Z rock occlusion, depthless `sharedColorPass` coalescing, and `measureBudget` CPU budget.
2. **Dynamic `CaveReverb` acoustic coupling flag (`apps/web/src/flags/underground-caves{.ts,.test.ts}`):**
   - `probeCaveEnclosure`: 6-cardinal + overhead rock ceiling SDF probe (positive = solid terrain matching `@arcward/worldgen`) distinguishing open canyons/trenches from roofed dug tunnels & caverns.
   - `computeCaveAcousticCoupling`: maps subterranean depth, geometric enclosure, nearby dug tunnel edit counts, and ring atmosphere/moisture into sanitized `CaveReverb` parameters (`enclosure`, `caveDepth`, `dripActivity`, `caveGain`, `rt60EstS`), silencing cleanly above ground or in vacuum.
   - Lazy `?flags=underground-caves` `FeatureFlag`: loads `@arcward/audio` & `@arcward/worldgen` only when enabled, dispatches `arcward:underground-cave-acoustics` events at 10 Hz, and starts a cave-focused `SoundscapeAudioHandle` on first user gesture (skipping duplicate `AudioContext` creation if `?flags=audio-soundscape` is already enabled).

## Verification (post-final-edit, local Apple Silicon + headless Chromium)

- `grep -rn "performance\.now" --include='*.test.ts' packages/render/src/underground-caves apps/web/src/flags/underground-caves.test.ts`: **0 matches**
- `pnpm exec biome check packages/render/src/underground-caves apps/web/src/flags/underground-caves.ts apps/web/src/flags/underground-caves.test.ts`: **7 files checked, 0 issues**
- `node tools/check/src/cli.ts`: **passed** (`layers, imports, determinism, task files, wgsl`)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: **4/4 tasks passed** (`849 ms`)
- `pnpm --filter @arcward/web build`: **468 modules built cleanly** (`395 ms`)
- `@arcward/render` Node (`config.test.ts` + `pass.test.ts`): **2/2 files, 6/6 tests passed** (`144 ms`)
- `@arcward/web` Node (`flags/underground-caves.test.ts`): **1/1 file, 4/4 tests passed** (`257 ms`)
- `@arcward/render` headless Chromium WebGPU (`src/underground-caves/pass.browser.test.ts`): **1/1 file, 3/3 tests passed** (`2.41 s`; warm frame CPU `0.160 ms` raw, `0.160 ms` norm, `factor 1.00x`, budget `0.5 ms`)

## Left unfinished

None.
