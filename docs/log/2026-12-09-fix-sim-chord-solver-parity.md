# Log — `fix(sim/craft/chord)`: Restore TS/WASM Bit-Exact Finite Paths & Overflow Fallbacks (`Refs #1644`)

**Tool / Model:** Antigravity (`[antigravity hydrogen-l-tf-high]`)
**Branch / Issue:** `antigravity/fix-sim-chord-solver-parity` · `Refs #1644`

## Root Cause (`#2263` Post-Merge Parity Regression)

`#2263` replaced finite fast-paths in `packages/sim/src/craft/chord/solver.ts` unconditionally with `Math.hypot(dx, dy)` and `(vThetaMax * vThetaMax) / (rMax * STANDARD_GRAVITY_MPS2)`, introducing small ULP drift relative to `packages/sim/src/craft/chord/wasm/chord-kernel.wat` (`L328-333` & `L600-605`).

## Fix

- `packages/sim/src/craft/chord/solver.ts`:
  - Removed `Math.hypot(dx, dy)` in `solveBallisticChord`: restored `const d2 = dx * dx + dy * dy` and `-(r0 * dx) / d2` whenever `Number.isFinite(d2) && d2 > 0`, falling back to overflow-safe `max(|dx|, |dy|)` scaling only when `d2` overflows float64 (`!Number.isFinite(d2)`).
  - Restored `(angMom * angMom) / (rMax * rMax * (rMax * STANDARD_GRAVITY_MPS2))` in `analyticalMinG` whenever finite and `> 0`, falling back to `(vThetaMax * vThetaMax) / (rMax * STANDARD_GRAVITY_MPS2)` only on overflow.
- `packages/sim/src/craft/chord/chord.test.ts`:
  - Added TS vs `chord-kernel.wat` parity assertions (`great` and `bishop`) alongside the `R = 1e160` overflow regression check.

## Checks

- `pnpm --filter @arcward/sim exec biome check .` — **PASS (`230` files)**
- `pnpm --filter @arcward/sim exec tsc --noEmit` — **PASS**
- `pnpm --filter @arcward/sim exec vitest run src/craft/chord/chord.test.ts src/craft/chord/wasm/wasm.test.ts` — **PASS (`16/16`: `12/12` `chord.test.ts`, `4/4` `wasm.test.ts`)**
- `pnpm --filter @arcward/sim exec vitest run --project node` — **`47` passed, `1` skipped (`src/water/capture.test.ts`); `407` passed, `1` skipped (`408` total)**
- `node tools/check/src/cli.ts` — **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
