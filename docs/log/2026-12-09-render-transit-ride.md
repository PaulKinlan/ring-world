# 2026-12-09 — render-transit-ride (#1334)

Tool / model: `[antigravity gemini-flash-next]`

## What was done

- Claimed `#1334` and added `docs/tasks/render-transit-ride.md` for Wave M4-A (`?flags=transit`, `docs/design/13-fast-travel.md`, `docs/design/24-streaming-and-lod.md`, `docs/design/30-accessibility.md`).
- Implemented **`packages/render/src/transit-ride/**`** (`0` edits to `packages/core`, `packages/render/src/index.ts`, or `sky-delighters/**`):
  - `types.ts`: `TRANSIT_RIDE_FLAG = 'transit'`, `TRANSIT_RIDE_PASS_ORDER = PASS_ORDER.clouds + 18` (`328`), WCAG ceilings `TRANSIT_WCAG_MAX_FLICKER_HZ = 2.5` and `TRANSIT_REDUCED_MOTION_HZ = 1.5`, allocation-free `computeTransitRideUniformsInto` mirroring `sim-transit` (`#1303`), smooth ease-in/out ride envelope, anti-spinward/spinward/cross-ring direction, weightless rim halo factor, and idle fast-path skipping (`shouldDraw = false` when `phase !== 'riding'`).
  - `transit-ride.wgsl`: Fullscreen triangle pass (`3` verts, zero vertex buffers) keeping the central sightline (`r < 0.34`) unobstructed while drawing peripheral compressed-ride speed streaks around outer edges, evacuated tube shimmer vs. weightless rim-express arch glow, and depth-gated (`depthTex`, `textureDimensions(depthTex, 0)`) WCAG-safe shadow-square day/night band shimmer across distant/sky depth.
  - `pass.ts`: Auto-discovered `RenderPassFactory` (`export const flag = 'transit'`), coalescing into `sharedColorPass` via `targets.internalWidth` / `targets.internalHeight` with `typeof` guards, standalone `try/finally` attachment view cleanup, `#initGen` async cancellation, and zero per-frame allocations.
  - `transit-ride.test.ts` & `pass.browser.test.ts`: Node unit tests (`3/3`) and WebGPU Chromium tests (`2/2`).

## Verification & measurements

All checks run on final code:

- `pnpm --filter @arcward/render exec biome check --write src/transit-ride/`: 4 files checked, 0 errors, 0 warnings.
- `pnpm --filter @arcward/render exec vitest run --project node src/transit-ride/`: **1 file, 3/3 tests PASS** (`123 ms`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/transit-ride/pass.browser.test.ts`: **1 file, 2/2 tests PASS** (`1.43 s` on Apple Metal 3, `0` WebGPU validation errors; verified idle `0` draws/`0` rgb, under-floor tube ride, weightless rim-express, and `sharedColorPass` coalescing).
- CPU frame encode (`@arcward/perfkit` `measureBudget`, 5 rounds, 1 warmup): **`0.120 ms`** (`0.120 ms` normalised, `factor 1.00`).
- `node tools/check/src/cli.ts`: **PASS**.
- `pnpm turbo run typecheck lint --affected`: **4/4 PASS** (`1.068 s`).
- `pnpm --filter @arcward/web build`: **PASS** (`524` modules, `561 ms`).

## Needs a real GPU

Labeled `needs-gpu-check` pending full end-to-end compressed-ride scene integration once `sim-transit` (`#1303`) drives live `TransitRidePass.setRideTelemetry(...)` on-ring to confirm `gpu.transit-ride <= 0.30 ms` hero / `<= 0.15 ms` laptop in-game.
