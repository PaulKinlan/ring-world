# Log: Zero-Import WAT/WASM Craft Particle & Uniform Solver (`#1792`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`render-trees`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-craft-particles-wasm`
- **Issue:** `Closes #1792`

## Summary

Accelerated `computeCraftVisualUniformsInto` (`packages/render/src/craft/particles.ts`) with a synchronous, zero-import WAT/WASM solver strictly under the `4,096 B` WebAssembly main-thread compilation cap:

1. **`packages/render/src/craft/wasm/particles-kernel.wat` (`4,067 B` compiled `.wasm`, 0 imports):**
   - Advances all smoothed `CraftVisualState` channels (`mountedBlend`, `boostRamp`, `rollRad`, `speedMps`, `airDensity`, `altAglM`, `overWaterBlend`, `energy`, `phaseS`) in `f64` precision via Cody-Waite range-reduced `exp_neg` and `mod_pos` matching JS `Math.exp` / `%`.
   - Computes atmospheric `machGlow`, `skimIntensity`, `groundWashIntensity`, `slipstreamIntensity`, and `orbitalWakeIntensity`, packs the 8x `vec4<f32>` uniform block (`32` floats), and emits up to `64` screen-space dust, ground-wash, and peripheral slipstream ribbon instances through one unified static-data-driven `$emit_batch` loop with branchless Horner `sin(life * PI)` (`< 2e-10` error).
2. **`packages/render/src/craft/wasm/build.ts` & `bytes.ts`:**
   - Compiles `particles-kernel.wat` via `wat2wasm`, enforces `WebAssembly.validate` + `<= 4,096 B`, and emits `CRAFT_PARTICLES_KERNEL_WASM_B64` (verified via `--check`).
3. **`packages/render/src/craft/wasm.ts` & `particles.ts`:**
   - Synchronously compiles `new WebAssembly.Module` once on load (`0` async, `0` external imports, pre-cached per-count `Float32Array` slice views for `0` steady-state heap allocations), wired into `computeCraftVisualUniformsInto` with automatic fallback to `computeCraftVisualUniformsIntoTs` on runtimes disallowing runtime Wasm compilation (`workerd`).
4. **`packages/render/src/craft/wasm.test.ts`:**
   - Verifies `4,067 B <= 4,096 B` byte size, zero imports, `<= 1e-5` differential parity across `none`/`suit`/`flycycle`/`ship`, `overWater` transitions, vacuum Mach suppression, `reducedMotion`, `low`/`high` tiers, non-finite edge guards, `workerd` TS fallback toggle, and Rule-9 `measureBudget` (`0.41–0.70 us/frame` normalised vs `50 us` real / `500 us` 10x CI limit).

## Benchmarks (Node v25, Apple Silicon, 100k iterations/tier after 5k warmup)

| Scenario | WASM (`us/frame`) | TS Reference (`us/frame`) | Speedup | Trails |
| --- | ---: | ---: | ---: | ---: |
| `hero-ship` (`speed=640, overWater, boost`) | `0.447` | `2.851` | **`6.37x`** | `60` |
| `hero-flycycle` (`speed=95, overWater, boost`) | `0.430` | `2.596` | **`6.03x`** | `60` |
| `hero-suit` (`speed=30, alt=2, boost`) | `0.267` | `1.299` | **`4.86x`** | `30` |

## Verification

- `node packages/render/src/craft/wasm/build.ts --check`: PASS (`particles-kernel.wasm: 4067 bytes (<= 4096)`)
- `pnpm exec biome check packages/render/src/craft/`: PASS (`13` files, `0` issues)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render exec vitest run --project node src/craft/`: PASS (`4/4` files, `21/21` tests)
- `pnpm --filter @arcward/render exec vitest run --project node`: PASS (`124/124` files, `798/798` tests)
- `pnpm turbo run typecheck lint --filter=@arcward/render...`: PASS (`22/22` tasks)
- `pnpm --filter @arcward/web run build`: PASS (`built in 642ms`)
