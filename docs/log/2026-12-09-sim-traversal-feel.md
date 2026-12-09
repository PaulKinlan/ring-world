# 2026-12-09 — Brisk Traversal Feel (`?flags=traversal-feel`, PR A)

- **Tool / model:** Antigravity (`gemini-4-neon`), agent `m2-craft`
- **Branch:** `antigravity/sim-traversal-feel`
- **Scope:** `packages/sim/src/player/{traversal-feel.ts,traversal-feel.test.ts,capsule.ts,system.ts,public.ts}`, `packages/sim/src/fly/{fly.ts,system.ts}` (Refs #331)

## What changed

Added an opt-in brisk exploration & traversal physics layer strictly behind `?flags=traversal-feel` (default walk/run/fly/FOV behaviour is 100% unchanged when the flag is off):

1. **Brisk 3-tier ground exploration speeds (`packages/sim/src/player/traversal-feel.ts`):**
   - Default exploration walk: **4.0 m/s** (`14.4 km/h`, `2.86×` faster than `1.4 m/s`; `500 m` drops from `5m 57s` to `2m 05s`).
   - Crouch slow-walk: **1.8 m/s** for close-up inspection.
   - Sprint (`Shift`): **9.5 m/s** (`34 km/h`; `500 m` in `53 s`, `1 km` in `1m 45s`).
   - Momentum Strider (auto-ramps after `2.0 s` sustained sprint over `2.5 s`, decaying if blocked by a cliff/wall): **15.0 m/s** (`1 km` in `~67 s`), plus up to **+25% downhill slope boost** (`<= 18.75 m/s`).
   - Walk-mode scroll wheel pace adjustment (`1.5–10.0 m/s`, `0.75 m/s` per notch) isolated from fly speed so trackpad/wheel scrolling while walking no longer silently mutates fly speed.
2. **Kinetic ground, air & jump forgiveness (`packages/sim/src/player/{capsule,system,traversal-feel}.ts`):**
   - Exponential ground acceleration (`14 /s`) and crisp deceleration (`16 /s`).
   - Airborne horizontal momentum preservation (`airAccel = 4 /s`, `airDrag = 0.35 /s`) instead of zeroing velocity when releasing keys mid-jump.
   - **120 ms coyote time** (ledge-off jump forgiveness, zero mid-air double-jumps) and **120 ms jump buffering** (pre-landing Space capture).
   - Springier exploration jump apex (`1.35 m` walk / `1.65 m` sprint at 1 g, scaling as `1 / gravityG`) via optional `jumpVelocityMps` parameter on `stepCapsule` (default `JUMP_VELOCITY_MPS` preserves the WASM flat fast path untouched).
3. **Smooth drone-like Free-Fly (`packages/sim/src/fly/{fly,system}.ts`):**
   - Brisk **25 m/s** starting fly speed (`log10(25)`), smooth exponential velocity damping (`8.5 /s`, `tau ~= 118 ms`) via `flyStepSmooth`, wheel-speed adjustment isolated to fly mode, and instant reset on teleport / mode exit / ring swap.
4. **Reduced-motion-safe camera polish (`packages/sim/src/player/traversal-feel.ts`):**
   - Velocity-driven vertical FOV widening (`+0°` walk -> `+3.5°` sprint -> `+6.0°` strider -> `+9.0°` high-speed fly, `tau ~= 180 ms`) plus subtle visual landing compression dip (`<= -0.09 m` for drops `>= 5 m/s`), both strictly clamped to `0` under `?flags=reduced-motion` or `setTraversalFeelReducedMotion(world, true)`.

## Checks & measurements

- `vitest run --root packages/sim --project node`: **51/51 test files, 438/438 tests passed** (1 skipped capture test), including **12/12 new tests** in `traversal-feel.test.ts` and full parity across `capsule.test.ts`, `wasm.test.ts`, `system.test.ts`, and `fly.test.ts`.
- Measured CPU budget on rolling hilly heightfield (`traversal-feel` sprint via `measureBudget`): **43.39 us/tick** (`factor 1.00`, real budget `300 us/tick`, 6.9× headroom; zero per-tick heap allocations).
- `tsc -p packages/sim/tsconfig.json --noEmit`: **0 errors**.
- `biome check` & `node tools/check/src/cli.ts`: **0 errors, 0 warnings**.
