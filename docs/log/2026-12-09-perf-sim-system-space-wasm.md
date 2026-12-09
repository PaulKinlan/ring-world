# Session log: `perf-sim-system-space-wasm` (#1556)

- **Tool & model:** `antigravity` (`[antigravity gemini-flash-next]`)
- **Date:** 2026-12-09
- **Issue:** #1556
- **Branch:** `antigravity/perf-1556-sim-system-space-wasm`

## What was done

Implemented a synchronous `<= 4,096 B` zero-import WAT/WASM acceleration kernel (`packages/sim/src/system-space/wasm/`) for `@arcward/sim`'s Float64 star-centered orbital kinematics, spin-matched guidance, nearest rim-port lookup, and 16-point trajectory preview (`packages/sim/src/system-space/`):

1. **Zero-import WAT kernel (`space-kernel.wat` -> `space-kernel.wasm`, `4,068 B <= 4,096 B`):**
   - Pure IEEE-754 float64 `$sin_shifted` (Cody-Waite split `pi/2` range reduction + degree-13/14 Taylor on `[-pi/4, pi/4]`), octant-reduced `$atan2`, `@arcward/core`-matching `$floor_mod` and `$delta_pos_s`.
   - Exploits exact `RingStarFrame` orthonormal basis symmetry (`ex = [1,0,0]`, `axisDir.x = 0`, `ez.x = 0`) to eliminate redundant basis cross-terms across coordinate transforms and orbital thrust.
   - Exported `updateFrame` (star-centered ring orbit/squares frame + shadow-plate phase), `ringToStarStandalone`, `starToRingStandalone`, `nearestPortStandalone`, and unified single-call `stepTickGuidance(isOrbital)` (frame update + orbital thrust/brake/spin-match + surface `starToRing` without `fromAbsS` object allocs + nearest port scan across up to `16` cached ports + guide port `ringToStar` + `16`-sample trajectory preview).
2. **Synchronous loader, static port cache & `workerd`-safe fallback (`wasm/index.ts`, `system.ts`):**
   - Decodes `bytes.ts` without Node-only imports and compiles via `new WebAssembly.Module` inside `try/catch` (returning `null` on Cloudflare `workerd` so pure-TS paths in `orbit.ts`, `ports.ts`, and `system.ts` execute transparently).
   - Caches static `RingSpec` scalars and up to `16` `RimLaunchPort` (`pos` + `dockPos`) entries per `RingSpec` identity so steady-state ticks transfer only live dynamic inputs/outputs (`0` heap allocations).
   - Zero edits to `packages/core`, `pnpm-lock.yaml`, `package.json`, `packages/sim/src/index.ts`, `sim/craft/chord`, `sim/thermals`, `sim/ecology`, `sim/fauna`, or `sim/presence`.
3. **Build verification & parity/budget tests (`wasm/build.ts`, `wasm/wasm.test.ts`):**
   - `build.ts --check` asserts byte-identical `.wasm` (`4,068 B <= 4,096 B`), `WebAssembly.validate`, and `bytes.ts`.
   - `wasm.test.ts` verifies zero host imports, parity across all 5 ring classes (`bishop`, `small`, `tuned`, `orbital`, `great`), seam wraps (`9.6e11 m`), standalone coordinate/port exports, full launch->orbital->brake->spin-match->return docking lifecycles, and `@arcward/perfkit` `measureBudget` with Rule-9 `10x` constant ceilings (`< 15.0 us/tick`).

## Measurements & checks

Measured on macOS arm64 via `@arcward/perfkit` `measureBudget` (`rounds=8`, `warmups=2`, `N=2000`):
- `space-kernel.wasm`: `4,068 bytes` (`<= 4,096 B` cap, `0` imports).
- `system-space` Great Ring orbital tick: `0.283 us/tick WASM` vs `0.883 us/tick TS` (`3.12x` speedup; Rule-9 `10x` ceiling `15.0 us` vs `1.5 us` real WASM budget).
- Existing `system-space.test.ts` active budget improved from `1.057 us/tick` (baseline) to `0.413 us/tick` (`budget = 150 us`).
