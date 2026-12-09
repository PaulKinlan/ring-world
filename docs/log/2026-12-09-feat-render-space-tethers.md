# 2026-12-09 — Orbital Space-Elevator Tethers & Climbing Cargo Light-Pods (`?flags=space-tethers`)

**Agent / model:** Antigravity swarm worker `light` (Gemini Pro Next)
**Branch:** `antigravity/feat-render-space-tethers`

## What was built

Implemented a standalone auto-discovered instanced render pass (`SpaceTethersPass`, gated behind `?flags=space-tethers` at `SPACE_TETHERS_PASS_ORDER = 352`, strictly after `clouds` 310 / `meteor-shower` 350 and before `resolve` 800) rendering towering luminous carbon-nanotube orbital space-elevator ribbons rising from dry highland anchor stations straight up toward the Ringworld sky arch — and on O'Neill cylinders, linking habitable dry land strips directly to the zero-G central axis hub while strictly excluding Option B glass window strips — complete with softly pulsing ascending/descending climbing cargo light-pods:

1. **Single-Draw Instanced Static Mesh (`mesh.ts`):** Packs 16-segment curved vertical carbon-nanotube elevator ribbon (`Part 0`), highland anchor station docking beacon (`Part 1`), and 4 climbing cargo light-pods (`Part 2` — 2 ascending cyan-white + 2 descending warm amber-gold) into one compact static buffer (`54` vertices, `126` `uint16` indices, `42` triangles/tether), rendering all `<= 24` visible tethers in 1 instanced draw call.
2. **Dry Highland Placement, Wrap Safety & Option B Exclusion (`placement.ts`):**
   - Defaults to `syntheticHeightRaw` (and resets cleanly to `syntheticHeightRaw` on `setGroundSampler(null)`), requiring dry highland elevation `h > 2.0 m` and verifying 4 cardinal footprint probes (`±24 m`, all `> 1.0 m` and finite).
   - Strictly excludes O'Neill Option B glass window strips (`isOneillWindowStrip` + `±60 m` safety margin via `isExcludedSpaceTetherWindow`).
   - Wrap-safe along `s = 0 / C` via `floorMod` / `deltaAlong` with zero-alloc compact-ring dedup (`minDcs`/`maxDcs` bounded by `cellCountS`).
   - Pre-allocated zero-alloc 128-slot cell-anchor cache keyed on `(ring, sampler, centerCellS, centerCellU, drawDistM)` keeps steady-state `encode()` at `~0.016 ms/frame` while recomputing live `ds`, `du`, and distance fade every frame.
   - Open Ringworlds tower skyward (`1.4..8.0 km`) with smooth atmospheric upper taper; O'Neill cylinders (`isCappedCylinder`) link cleanly to the zero-G central axis hub (`min(radiusM * 0.96, 8000 m)`) with a luminous axial hub flare.
3. **Curved Cylinder WGSL & Hardened Lifecycle (`space-tethers.wgsl`, `pass.ts`):**
   - Conditional `shader-f16` (`buildSpaceTethersShaderWgsl(useF16)`) with pure-`f32` fallback while keeping `CYLINDER_MATH_WGSL` (`cylinderCamRelPos`) and clip-space projection in `f32`.
   - True homogeneous clip-space ribbon clipping (no per-vertex collapse), reversed-Z depth occlusion (`depthWriteEnabled: false`, `depthCompare: 'greater-equal'`), additive HDR blending, `0` `pow()`, `0` `dpdx`/`dpdy`/`fwidth`, `0` barriers, `0` `discard;`.
   - Strict `0`-draw fast-skip on `disabled`, `wrecked`, `underground` (`h < -25 m`, `enclosure >= 0.85`, depth `>= 10 m`, or `setUnderground(true)`), and `empty` regions.
   - Coalesces into `ctx.sharedColorPass` (5-arg `applySharedColorViewport`), standalone `depthReadOnly: true` + `try/finally { rp?.end(); }` view clear, `#initToken`/`#destroyed` hardened async init & idempotent `destroy()`, zero per-frame allocations in `encode()`, and exact `0`-byte `prefers-reduced-motion` freeze.

### Files owned & changed

- `packages/render/src/space-tethers/mesh.ts`
- `packages/render/src/space-tethers/placement.ts`
- `packages/render/src/space-tethers/space-tethers.wgsl`
- `packages/render/src/space-tethers/pass.ts`
- `packages/render/src/space-tethers/pass.test.ts`
- `packages/render/src/space-tethers/pass.browser.test.ts`
- `docs/log/2026-12-09-feat-render-space-tethers.md`
(`0` edits to `index.ts`, `public.ts`, existing passes, `packages/core`, lockfile, workflows.)

## Measurements & Verification

- **Real Apple Metal 3 GPU (`chromium-isolated`, `1920x1080`, `timestamp-query`, `f16=true`, `sw=false`, `visible=24`):**
  - `pass.browser.test.ts`: **3/3 PASS** (`193 ms`), `0` WGSL errors (both `f32` and `shader-f16`), `0` WebGPU validation errors.
  - `1080p` GPU `timestamp-query` (`n = 22`): **`p50 = 0.0412 ms`** (strictly `<= 0.12 ms` Metal 3 budget — `2.9x` headroom; `p95 = 0.3174 ms`).
  - Reversed-Z foreground depth occlusion test: **`0` leaked pixels** (`maxByteDiff = 0`).
  - `prefers-reduced-motion`: **`0`-byte diff** across `+60 s`.
  - Option B O'Neill cylinder (`islandThreeBanded`): visibly draws dry-strip axial-hub tethers (`> 0` tethers, `0` window-strip violations).
  - `wrecked`, underground (`h = -40 m` & `setUnderground(true)`), and `enabled = false`: strict **`0` draws** and **`0` pixel diff** vs disabled.
- **Node CPU perfkit (`@arcward/perfkit` `measureBudget`, `rounds: 7, warmups: 3, pauseMs: 10`, `runnerFactor = 1.00`):**
  - `200x encode()` (`24` visible tethers): **`3.2417 ms`** (`normalisedMs = 3.2417 ms`, `0.0162 ms/frame`; real budget `5.0 ms`, Rule-9 `10x` CI cap `< 50.0 ms`).
- **Checks:**
  - `pnpm exec biome check packages/render/src/space-tethers/`
  - `pnpm --filter @arcward/render exec tsc --noEmit`
  - `pnpm --filter @arcward/render exec vitest run --project node src/space-tethers/`
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/space-tethers/pass.browser.test.ts` (Apple Metal 3)
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web run build`
