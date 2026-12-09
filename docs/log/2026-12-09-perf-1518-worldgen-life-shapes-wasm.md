# 2026-12-09: `perf-1518-worldgen-life-shapes-wasm` (Tree Shapes WAT/WASM Kernel)

- **Agent:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Issue:** `#1518` (`enhancement,size-S`, Wave-25 assignment from `#3804`)
- **Branch:** `antigravity/perf-1518-worldgen-life-shapes-wasm` (from `origin/main@b264a69f`)
- **Owns:** `packages/worldgen/src/life/shapes/**`, `docs/log/2026-12-09-perf-1518-worldgen-life-shapes-wasm.md`
- **Status:** Complete — zero-import synchronous WAT/WASM kernels implemented, `0`-ULP parity verified across all 8 tree species × 4 variants + standalone multi-chunk card/needle/frond + edge-clamping cases, full `@arcward/worldgen` Node suite passing.

## Baseline

Measured before WASM changes (`vitest --project node src/life/shapes/wasm/wasm.test.ts` on `origin/main@b264a69f`):
- `growTree` across all 32 tree combinations (8 species × 4 `TREE_VARIANTS`): `0.4322 ms/tree`
- Hot geometry + foliage kernel synthetic workload (`40` bark tubes + `300` card foliage sites + LOD1 merge): `0.5360 ms` (~85–90% of `growTree` runtime)

## Design & Implementation

1. Split the zero-import WAT/WASM pipeline cleanly into two synchronous modules, each strictly `<= 4,096 B` so `new WebAssembly.Module(bytes)` compiles synchronously on browser main threads, Web Workers, and Node with pure-TS fallbacks (`*Ts` / inline fallback paths) preserved for `workerd` CSP or out-of-range inputs:
   - `packages/worldgen/src/life/shapes/wasm/shapes-kernel.wat` -> `shapes-kernel.wasm` (**`4,001 B`**): `emitTube` (bark tubes + endcap tips, precomputed `radialSides` `@arcward/detmath` circle table), `emitFoliageChunk` for `card` (octahedral clusters) and `needle` (dual-wedge & simplified wedge fans).
   - `packages/worldgen/src/life/shapes/wasm/frond-kernel.wat` -> `frond-kernel.wasm` (**`3,130 B`**): `emitFrondChunk` for `frond` blades (simplified 6-vert octahedra & detailed 10-vert 2-section arched hulls).
2. Deterministic `0`-ULP IEEE-754 parity:
   - Vector normalization uses `const inv = 1 / f64.sqrt(lSq); x * inv` identically to `norm3` in `geom.ts`.
   - `orthonormal`, `clampLeafPos` (normalizing inverted `[minY, maxY]` and `maxR <= 0` in JS and `$clamp_hv` before kernel entry), hull face-normal accumulation, and `f32.demote_f64` vertex quantization match pure TS bit-for-bit.
   - Trigonometric angles remain strictly deterministic via `@arcward/detmath` (`dcosBatch`/`dsinBatch`) in JS chunks of `MAX_CHUNK = 128` sites synchronized in exact per-site `Pcg32` RNG lockstep.
   - All scratch regions in the 4-page (`262,144 B`) linear memory are disjoint (`0x0080..0x0358` hull/frame scratch vs `0x0380` output counts vs `0x0400..` tables/entries/outputs).
3. Added `MeshBuilder.appendWasmBatch` in `packages/worldgen/src/life/shapes/geom.ts` (avoiding per-tube subarray wrapper allocations on small branch tubes `vDelta <= 96`) and WASM dispatch in `emitTube` (`geom.ts`) and `emitFoliageSites` (`foliage.ts`).

## Verification & Measurements

- **Build check:** `node packages/worldgen/src/life/shapes/wasm/build.ts --check` PASS (`shapes-kernel.wasm` `4,001 B <= 4,096`, `frond-kernel.wasm` `3,130 B <= 4,096`).
- **Format & lint:** `pnpm exec biome check packages/worldgen/src/life/shapes docs/log/2026-12-09-perf-1518-worldgen-life-shapes-wasm.md` -> `0` errors, `0` warnings across `13` files.
- **Repo invariants:** `node tools/check/src/cli.ts` PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`).
- **Parity (`src/life/shapes/`):** `0`-ULP byte-for-bit `positions`/`normals`/`attrs`/`indices`/`lods`/`heightM`/`radiusM` and `fingerprintTreeMesh` identity across all 8 tree species × 4 variants (`golden.test.ts` + `wasm.test.ts`), `grow.test.ts` (`11/11` including `#911` inverted/negative bounds & outward winding checks), and `260`-site multi-chunk `card`/`needle`/`frond` tests.
- **Speedup (`measureBudget`, Rule 9 `10x` constant ceiling `20 * 10 ms` per variant):**
  - Isolated `src/life/shapes/wasm/wasm.test.ts`:
    - `growTree (32 trees)`: TS = **`0.4268 ms/tree`** -> WASM = **`0.2335 ms/tree`** (**`1.83x`**)
    - `kernel (40 tubes + 300 cards)`: TS = **`0.5466 ms`** -> WASM = **`0.2051 ms`** (**`2.66x`**)
  - Full `@arcward/worldgen` Node suite (`51/52` files passed, `1` pre-existing skip `picture.test.ts`; `278/279` passed, `1` skipped, `17.51s`):
    - `growTree (32 trees)`: TS = **`0.5714 ms/tree`** -> WASM = **`0.3200 ms/tree`** (**`1.79x`**)
    - `kernel (40 tubes + 300 cards)`: TS = **`0.4913 ms`** -> WASM = **`0.2162 ms`** (**`2.27x`**)
- **Workspace build & checks:** `pnpm turbo run typecheck lint --affected` (`6/6` packages: `@arcward/worldgen`, `@arcward/sim`, `@arcward/web`) PASS; `pnpm --filter @arcward/web build` (`661` modules, `836 ms`) PASS.
