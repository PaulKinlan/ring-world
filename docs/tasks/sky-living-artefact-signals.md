---
id: sky-living-artefact-signals
title: "Living-artefact sky macro-signals on weathered, failing, and wrecked rings (#180)"
milestone: M2
wave: 12
package: packages/render
owns:
  - packages/render/src/sky-living-artefact/**
  - apps/web/src/flags/sky-living-artefact-signals.ts
  - tools/bench/gpu-checks/sky-living-artefact-signals.ts
depends_on: [core-contracts, ringspec, light, light-artificial, render-core, render-sky, render-atmosphere-hifi, m1-integration]
critical_path: false
size: M
design: [00-vision.md, 02-star-and-day-night.md, 04-rendering.md, 28-lore-and-discovery.md, 30-accessibility.md, 33-visual-target.md]
---

## Goal

Reinforce the **"Built by someone"** (`00-vision.md`) and **"Mysteries that need no text"** (`28-lore-and-discovery.md`) pillars at ring-wide sky scale by adding deterministic, seed-locked macro-signals (`weathered`, `failing`, and `wrecked` rings; quiet on `pristine` rings) behind `?flags=sky-living-artefact-signals`. Because `SkyPass` (`render-sky`, order `260`) and `HifiSkyPass` (`render-atmosphere-hifi`, order `260`) stand in for one another and dead/dim Scheme C segment gaps already shipped in `light-artificial`, implementing this as a dedicated additive sky-overlay pass (`packages/render/src/sky-living-artefact/`, order `266` right after `SkyDelightersPass` `265`) makes the signals work uniformly on both M1 and M1.5 paths, costs `0 ms` when the flag is off, and keeps `@arcward/core` unchanged.

## Consumes

- `RingSpec` (`seed`, `condition: 'pristine' | 'weathered' | 'failing' | 'wrecked'`, `light`, `radiusM`, `widthM`, `circumferenceM`, `rimWallHeightM`, `star`) and `PASS_ORDER`, `RenderPass`, `RenderPassFactory`, `FRAME_UNIFORMS_WGSL`, `absS`, `floorMod` from `@arcward/core`.
- `createLightSample`, `lightAtInto`, `lightUniforms` (Scheme A `ShadowPlates` slot geometry and Scheme C `deadMask` / `dimMask` packed indices) from `@arcward/light`.
- `writeSkyCameraUniforms` (`packages/render/src/sky/geometry.ts`), `SCENE_COLOR_FORMAT` / `SCENE_DEPTH_FORMAT` (`packages/render/src/frame/targets.ts`), and `SkyDelightersPass` / `delighters.wgsl` (`archCoverage` helper pattern and uniform-control-flow `dpdx`/`dpdy` `pixAng`) as pattern references in `@arcward/render`.
- `analyzeRgbaFlashFrames` / `pnpm bench --flash-check` (`tools/bench/src/flash.ts`) for WCAG 2.2 SC 2.3.1 (`<= 3 Hz`) flash compliance (`30-accessibility.md`, `33-visual-target.md` Pillar 10).

## Produces

- **Deterministic CPU scheduler (`packages/render/src/sky-living-artefact/schedule.ts`):**
  - Zero DOM / zero `Math.random()` / zero per-frame allocations, seeded strictly from `ring.seed` + `ring.condition` using 32-bit integer avalanche hashing (`seedToU32` / `mix32` parity with `sky-delighters/schedule.ts`).
  - Condition scaling (`pristine`: `0` active faults; `weathered`: subtle slow maintenance pulses/beacons; `failing`: periodic plate station-keeping burns + rim venting plumes + beacons; `wrecked`: frequent/intense plumes, stalled-plate burn clusters, artificial fault discharges, and beacon bursts).
  - Bounded uniform-packed slots:
    - **Shadow-plate station-keeping thruster pulses** (`light.kind === 'squares'`): up to `4` bounded slots placed along deterministic plate corners (`plateRadiusM / radiusM`, `count`, `periodS`, `phase`), softly pulsed (`<= 0.5 Hz` smooth envelope, never `> 3 Hz`), visible in night/twilight sky.
    - **Rim-wall breach atmospheric venting plumes** (`rimWallHeightM > 0`): up to `2`–`4` bounded breach origins pinned to `(sNorm, ±1)` on rim walls (`failing`/`wrecked`), emitting soft fan plumes expanding upward past `rimWallHeightM` into vacuum and sunlit by `lightAtInto`.
    - **Arch transit & survey beacons**: up to `4` bounded pinpoint telemetry/laser beacon positions on the far arch `(sNorm, uNorm)` with slow smooth phase modulation (`<= 0.5 Hz`), clipped cleanly to `archCoverage > 0.05`.
    - **Dead-segment fault discharge arcs** (`light.kind === 'artificial'` with `artificial.condition < 1`): optional slow ember/arc wisps anchored deterministically to the same `deadMask` / `dimMask` segment boundaries computed by `lightUniforms`.
- **Render pass (`packages/render/src/sky-living-artefact/pass.ts` + `signals.wgsl`, exported `flag = 'sky-living-artefact-signals'`):**
  - Auto-discovered via `packages/render/src/frame/passes.ts` at order `266` (`SKY_DELIGHTERS_PASS_ORDER + 1`), `loadOp: 'load'`, `storeOp: 'store'`, `depthCompare: 'equal'`, `depthReadOnly: true` (hardware early-Z skips every opaque pixel), additive blend, pre-allocated descriptors/bind-group/typed arrays (zero per-frame allocations in `encode()`).
  - Guarded `#initToken` / `try/catch` cleanup on async pipeline creation and full GPU resource disposal on `destroy()`.
  - Fast-path `draw(0)` / skip pass when `condition === 'pristine'` and no slots are active (`0.00 ms`).
- **App flag (`apps/web/src/flags/sky-living-artefact-signals.ts`):**
  - Wires `?flags=sky-living-artefact-signals` into the live game cleanly without affecting default M1/M1.5 frames when off.
- **GPU check & flash harness (`tools/bench/gpu-checks/sky-living-artefact-signals.ts`):**
  - Captures deterministic failing/wrecked views on `great` (squares) and `small` (artificial) presets and runs `analyzeRgbaFlashFrames` (`<= 3 Hz`).

## Steps

1. Write pure Node unit tests first in `packages/render/src/sky-living-artefact/schedule.test.ts` verifying determinism across identical seeds, `pristine` zero-slot fast-skip, coordinate finiteness (`NaN`/zero-radius/zero-rim guards), fixed-slot count bounds, and smooth envelope frequency strictly `<= 0.5 Hz` (well below WCAG `3 Hz`).
2. Implement `packages/render/src/sky-living-artefact/schedule.ts` (zero allocations inside per-frame `evaluate*Into`).
3. Implement `packages/render/src/sky-living-artefact/signals.wgsl` and `pass.ts` (`flag = 'sky-living-artefact-signals'`, order `266`, pre-allocated uniforms/bind groups, `#initToken` lifecycle safety) + `lifecycle.test.ts` (null/mock device `init`/`resize`/`destroy` parity) + `pass.browser.test.ts` (renders cleanly on `pristine`, `failing`, and `wrecked` seeds with `0` WebGPU validation errors and additive pixel deltas verified).
4. Add `apps/web/src/flags/sky-living-artefact-signals.ts` and `tools/bench/gpu-checks/sky-living-artefact-signals.ts`. Run `pnpm bench --gpu-check sky-living-artefact-signals` and `--flash-check`, verify behind `?flags=sky-living-artefact-signals` on the Cloudflare preview URL, and record measurements in `docs/log/`.

## Definition of done

- `pnpm check`, `node tools/check/src/cli.ts`, `@arcward/render` node + browser tests (`pass.browser.test.ts`, `lifecycle.test.ts`), and `apps/web` build pass with `0` errors.
- Pass adds `0` GPU/CPU cost when `?flags=sky-living-artefact-signals` is absent, and emits `0` draw calls when active on `pristine` rings.
- No signal exceeds WCAG 2.2 SC 2.3.1 `3 Hz` flash threshold (`--flash-check` PASS).
- Pass GPU cost fits inside `<= 0.15 ms` p95 on laptop tier (`1920x1080`) and `<= 0.20 ms` p95 on hero tier (`2560x1440`) on Apple Metal 3 hardware WebGPU (`0` console/page/WebGPU validation errors).
- Verified behind `?flags=sky-living-artefact-signals` on the Cloudflare preview URL (`great` and `small` failing/wrecked seeds).

## Needs a real GPU

Run `pnpm bench --gpu-check sky-living-artefact-signals` (and `pnpm bench --flash-check`) on Paul's Mac (`apple · metal-3`) and commit measurements to `docs/log/gpu/` before removing `needs-gpu-check`:

- Pass GPU cost `<= 0.15 ms` p95 on laptop tier (`1920x1080`) and `<= 0.20 ms` p95 on hero tier (`2560x1440`) with `0` console, page, and WebGPU validation errors.
- WCAG 2.2 SC 2.3.1 `--flash-check` (`<= 3 Hz` flash rate) passes across failing and wrecked `great` (squares) and `small` (artificial) seeds.
- Visual inspection of `great` and `small` failing/wrecked captures confirms station-keeping plate pulses, rim breach plumes, arch beacons, and dead-segment discharge wisps behind `?flags=sky-living-artefact-signals`.

## Out of scope

- Changing Scheme A shadow-plate angular velocities/positions in `@arcward/light` (`packages/light/src/squares.ts`) so stalled plates alter ground shadows (requires a dedicated `@arcward/light` + `SkyPass` / `HifiSkyPass` PR to preserve CPU/GPU light bit-consistency).
- Opaque silhouette notches cut out of analytic rim walls inside `SkyPass` (`packages/render/src/sky/sky.wgsl`) or `HifiSkyPass` (`packages/render/src/atmosphere-hifi/hifi-sky.wgsl`).
- Re-implementing Scheme C dead/brownout artificial light segments (already implemented in `light-artificial` and `packages/render/src/sky/artificial/`).
- Clickable/scannable lore entries or decoded survey beacons in `@arcward/sim` / `@arcward/ui` (`28-lore-and-discovery.md` atlas integration).
