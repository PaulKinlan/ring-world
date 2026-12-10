# 2026-12-09 — Niven's Ringworld Orbiting Shadow-Square Eclipse Curtain, Tether Filaments & Rim Twilight Glow (`?flags=shadow-squares`)

**Agent / model:** Antigravity swarm worker `light` (Gemini Pro Next)
**Branch:** `antigravity/feat-render-shadow-square-eclipse`

## What was built

Implemented a standalone auto-discovered sky/post overlay render pass (`ShadowSquaresPass`, gated behind `?flags=shadow-squares` at `SHADOW_SQUARES_PASS_ORDER = 264`, right after `SkyPass`/`HifiSkyPass` 260, `ArchOpticsPass` 262, and `GalacticBandPass` 263, and before `SkyDelightersPass` 265 & `SceneCopy` 270) bringing Larry Niven's iconic Ringworld inner shadow-square ring to life:

1. **Monolithic Orbiting Shadow Squares:** Analytic ray-cylinder intersection against the inner shadow-square ring (`radius = pOverR * R`), aligned directly with `@arcward/light` Scheme A (`ring.light.kind === 'squares'`) parameters (`count`, `plateRadiusM`, `angularLength`, `periodS`, `phase`) and synthesizing a canonical 20-square inner ring on open `orbital` Ringworlds. Silhouettes cleanly in front of the overhead Ringworld arch and deep-space starfield via premultiplied-alpha compositing, occluded naturally behind nearby rising horizon arch, with subtle scrith rib shading and star-backlit rim bevels.
2. **Glinting Shadow-Square Wire Tether Filaments:** Razor-sharp AA superconducting cables connecting adjacent squares across sunlit gaps (central spine + upper/lower guide tethers) with sun-facing anisotropic metallic glint and calm travelling sheen.
3. **Solar Eclipse Corona & Diamond-Ring Chromospheric Flare:** Pearly 6-lobe equatorial magnetic corona streamers flaring out from behind the dark monolith's silhouette (`plateCoronaOcc = 1 - 0.94 * nearPlateCov`) plus a ruby-gold Baily's-bead diamond-ring flare centered on the exact uncovered solar limb (`diamondSide = -1 / +1`) during ingress/egress (`penumbra`).
4. **Umbral Twilight Horizon Band Modulation:** Subtle copper-amber to rose-violet atmospheric twilight glow hugging the open horizon (`dir.z in [-0.04, 0.40]`) during shadow-square eclipse passage, smoothly scaled by `airFade` (muted on airless rings).
5. **Fast-Skip, Depth Occlusion & Hardened Lifecycle:**
   - Strict `0`-draw fast-skip on O'Neill capped cylinders (`ring.ends === 'caps'`), artificial-lit rings, underground cameras (`view.h < -25 m`, cave `enclosure >= 0.85`, depth below surface `>= 10 m`, or `setUnderground(true)`), `enabled = false`, or `intensity <= 1e-4`.
   - Hardware early-Z sky-only (`depthCompare: 'equal'` at reversed-Z `0.0`, `depthWriteEnabled: false`, `depthReadOnly: true`) with `ctx.sharedColorPass` coalescing — `0` pixels ever paint over foreground terrain/structures.
   - Conditional `shader-f16` (`buildShadowSquaresShaderWgsl(useF16)`) with pure-`f32` fallback while keeping ray reconstruction and ray-cylinder geometry in `f32`.
   - Zero per-frame heap allocations in `encode()`, `#initToken`/`#destroyed` hardened async init & idempotent `destroy()`, nested `try/finally` around standalone `rp?.end()`, full `NaN`/`±Infinity`/`-0` sanitization, and exact `0`-byte `prefers-reduced-motion` freeze.

### Files owned & changed

- `packages/render/src/shadow-squares/types.ts`
- `packages/render/src/shadow-squares/math.ts`
- `packages/render/src/shadow-squares/shadow-squares.wgsl`
- `packages/render/src/shadow-squares/pass.ts`
- `packages/render/src/shadow-squares/public.ts`
- `packages/render/src/shadow-squares/pass.test.ts`
- `packages/render/src/shadow-squares/pass.browser.test.ts`
- `packages/render/src/index.ts` (1-line sorted barrel export `export * from './shadow-squares/public.ts';`)
- `docs/log/2026-12-09-feat-render-shadow-square-eclipse.md`

## Measurements & Verification

- **Real Apple Metal 3 GPU (`chromium-isolated`, `1920x1080`, `timestamp-query`, `f16=true`, `sw=false`):**
  - `pass.browser.test.ts`: **3/3 PASS** (`194 ms`), `0` WGSL errors (both `f32` and `shader-f16`), `0` WebGPU validation errors.
  - `1080p` GPU `timestamp-query` (`n = 22`): **`p50 = 0.1717 ms`** (strictly `<= 0.25 ms` Metal 3 budget; `p95 = 1.2305 ms`).
  - Depth occlusion test: **`0` leaked pixels** over reversed-Z foreground occluder (`maxByteDiff = 0`).
  - `prefers-reduced-motion`: **`0`-byte diff** across `+60 s`.
  - O'Neill cylinder (`islandThree`), underground (`h = -40 m` & `setUnderground(true)`), and `enabled = false`: strict **`0` draws** and **`0` pixel diff** vs baseline.
  - Note: Initial Metal 3 readback caught `uRim` edge-bevel bleed and corona-over-plate bleed at low resolution (`maxDarkDrop = 37.3`), fixed by clamping rim inner edge (`max(zp - uAA * 1.5, zp * 0.78)`) and occluding corona behind the near monolith (`1 - 0.94 * nearPlateCov`).
- **Node CPU perfkit (`@arcward/perfkit` `measureBudget`, `rounds: 7, warmups: 3, pauseMs: 10`, `runnerFactor = 1.00`):**
  - `500x encode()`: **`1.0982 ms`** (`normalisedMs = 1.0982 ms`, `~2.20 µs/frame`; real budget `1.5 ms`, Rule-9 `10x` CI cap `< 15.0 ms`).
- **Checks:**
  - `pnpm exec biome check packages/render/src/shadow-squares/ packages/render/src/index.ts`
  - `pnpm --filter @arcward/render exec tsc --noEmit`
  - `pnpm --filter @arcward/render exec vitest run --project node src/shadow-squares/`
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadow-squares/pass.browser.test.ts` (Apple Metal 3)
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web run build`
