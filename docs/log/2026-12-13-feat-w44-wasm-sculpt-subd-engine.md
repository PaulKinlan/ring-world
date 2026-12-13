# 2026-12-13 — `feat(models): WAT/WASM v128 sculpt, subdivision, SDF Surface-Nets, Taubin & QEM LOD pipeline (#5873)`

- **Issue:** `#5873` (Wave 44-A)
- **Branch:** `antigravity/feat-5873-wasm-sculpt-subd-engine`
- **Owns:** `tools/models/src/sculpt/**`, additive re-export in `tools/models/src/index.ts`, `docs/log/2026-12-13-feat-w44-wasm-sculpt-subd-engine.md`

## Implementation Plan
- Bounded WAT/WASM `v128` SIMD kernel (`tools/models/src/sculpt/wasm/sculpt-kernel.wat`, explicit `(memory (export "memory") N M)`, `0` imports, `<= 4,096 B`) with fail-closed TS fallback (`CompileError` / `RangeError` / memory cap):
  1. **Catmull-Clark quad subdivision** with Pixar semi-sharp crease weights (`creaseWeight >= 0`, edge & vertex smoothing rules, quad-to-tri tessellation).
  2. **Loop triangle subdivision** with interior `beta` (`3/16` for valence 3, Warren/Loop formula) + boundary & semi-sharp crease rules (`edgeWeight` lerp between smooth Loop and sharp crease midpoint).
  3. **Declarative Volumetric SDF DSL + `v128` Surface-Nets Mesher** (`sphere`, `box`, `roundBox`, `capsule`, `torus`, `ellipsoid`, `catmullRomChain`, `bezierLathe`, `smin`/`smax`/`smoothSubtract`/`intersect`, `twist`/`bend`, optional grayscale relief-stamp heightfield displacement) with `64x64x64` SIMD grid evaluation + dual Surface-Nets quad extraction.
  4. **Taubin `lambda|mu` volume-preserving smoothing** (alternating `lambda` & `mu` Laplacian passes inside `v128` WASM + boundary locking).
  5. **Crease-weighted smooth normals + automatic planar/box/cylindrical UV projection + QEM 3-LOD decimation & colour-free `SourceMesh` / `MODEL_VERTEX_LAYOUT` `.glb` export** (reusing `encodeModelGlb`, `bakeMasks`, `simplifyMeshDetailed`).

## Checks & Budgets
- Pending implementation, parity tests (`TS` vs `WASM v128`), and `sculpt.bench.ts` (`>= 5x` WASM `v128` speedup, `64^3` `< 40 ms`, 2x 300-face cage `< 3 ms`).
