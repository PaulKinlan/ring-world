# Modularizing `packages/render/src/fauna/meshes.ts` (`#6885`)

- **Task / Issues:** `#6885` (`Refs #5374`)
- **Date:** 2026-12-16
- **Branch:** `antigravity/render-fauna-meshes-split-6885`

## Summary

Split the `3,327`-LOC `packages/render/src/fauna/meshes.ts` god-file into cohesive, circular-free modules all strictly `<= 600` LOC while preserving bit-for-bit identical vertex and index atlas buffers, and graduated `packages/render/src/fauna/meshes.ts` out of `tools/check/src/ratchets/god-files-allowlist.json` (`-3,327` cap LOC):

- `packages/render/src/fauna/meshes/sculpt-math.ts` (`191` LOC): geometry helpers (`clamp01`, `smoothstep`, `normalize3`, `cross3`, `dot3`, `catmullRom`), `Vec3`/`TWO_PI`/`DEG`/`MAT` constants, station/mesh interfaces, and `SculptPartWriter`.
- `packages/render/src/fauna/meshes/sculpt-spline.ts` (`317` LOC): `writeSplineTube` parallel-transport 3D spline loft helper.
- `packages/render/src/fauna/meshes/sculpt-builder.ts` (`568` LOC): `SculptMeshBuilder` (part buffer welding, crease-split smooth normals, baked crevice/hemisphere/ground AO, ellipsoid, cambered airfoil, and spline tube delegation).
- `packages/render/src/fauna/meshes/grazer.ts` (`507` LOC): `buildGrazer` (`planId = 0`).
- `packages/render/src/fauna/meshes/glider.ts` (`295` LOC): `buildGlider` (`planId = 1`).
- `packages/render/src/fauna/meshes/shoaler.ts` (`392` LOC): `buildShoaler` (`planId = 2`).
- `packages/render/src/fauna/meshes/burrower.ts` (`481` LOC): `buildBurrower` (`planId = 3`).
- `packages/render/src/fauna/meshes/construct.ts` (`585` LOC): `buildConstruct` (`planId = 4`).
- `packages/render/src/fauna/meshes.ts` (`80` LOC): thin `buildAllFaunaMeshes()` entry point + atlas cache.
- `tools/check/src/ratchets/god-files-allowlist.json`: removed `"packages/render/src/fauna/meshes.ts": 3327`.

## Bit-for-Bit Atlas Parity Verification

Verified `buildAllFaunaMeshes()` produces identical SHA-256 hashes before and after modularization across all `5` species and `3` LODs:
- `vertices` (`Float32Array`, `139,248` floats): `498c856b6fe147618e0ae134abd3248b4f9ca4a9167ba06723df2bbdf56e78c9`
- `indices` (`Uint32Array`, `38,979` indices): `881d05825c39cf9e969d595941aecdc607829bb083c7a9c943ec755ee6ac6d69`

## Verification

- Stage-1 off-GPU checks (`0` Chromium): `env -u CI pnpm check --strict --browser=none`, `node tools/check/src/cli.ts`, `@arcward/render` fauna Node tests, `typecheck`, `biome check`.
- Stage-2 browser checks (queued on `[chromium-slot]`): full `pnpm check` + `env -u CI pnpm --filter @arcward/tool-bench test:browser` (`17/17` metal-3 visual refs).
