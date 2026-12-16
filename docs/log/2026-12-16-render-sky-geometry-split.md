# 2026-12-16 — Split `sky/geometry.ts` into cohesive submodules (#7004, Refs #5374)

## Summary

Modularized `packages/render/src/sky/geometry.ts` from `1,113` LOC down to `44` LOC and graduated `"packages/render/src/sky/geometry.ts": 1113` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,113` allowlisted god-file LOC).

## Module Layout (Strictly Acyclic DAG)

- `packages/render/src/sky/geometry.ts` (`44` LOC): public barrel re-exporting 100% of original value/function exports (`24`) and type exports (`5`).
- `packages/render/src/sky/geometry-setup.ts` (`323` LOC): sky constants, `clampSkyBasinHeightM`, `SkyCameraSetup` / hit / airmass types, `ringAirThicknessM`, arch helpers, `makeSkyCameraSetup`, and zero-allocation `writeSkyCameraUniforms`.
- `packages/render/src/sky/geometry-intersect.ts` (`255` LOC): `intersectRing`, `intersectRingF32`, `intersectRimWalls`, and `rimWallPlaneDistance`.
- `packages/render/src/sky/geometry-airmass.ts` (`346` LOC): `GRAZING_AIR_GAP_SHELLS`, `airPathAirmasses`, `airPathAirmassesF32`, `centralStarVector`, `intersectPlateRing`, and `localToInertial`.
- `packages/render/src/sky/geometry-frustum.ts` (`202` LOC): `SKY_FRUSTUM_WALL_BIT`, `SKY_FRUSTUM_PLATES_BIT`, and `skyFrustumVisibilityMask`.
- `packages/render/src/sky/geometry-split.test.ts` (`194` LOC): unit invariants locking `<= 600` LOC across `geometry.ts` and every `geometry-*.ts` module, `0` `performance.now()` calls, strictly acyclic import DAG, 100% runtime export parity, and exact SHA-256 digests of canonical uniforms/rays/airmass/frustum outputs.

## Checks

### Stage-1 (offline / `--browser=none`, `origin/main@772be023c`)

- `pnpm exec biome check` on `packages/render/src/sky/geometry*.ts` and `tools/check/src/ratchets/god-files-allowlist.json`: passed (`8` files, `0` warnings/errors)
- `pnpm --filter @arcward/render exec vitest run --project node src/sky/ src/atmosphere/lut.test.ts src/atmosphere/pass.test.ts src/atmosphere-hifi/lifecycle.test.ts src/signal-fires/far.test.ts`: passed (`18` files, `145` tests)
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: run on committed HEAD

### Stage-2 (Chromium / GPU, pending `[chromium-slot]` grant)

- Pending `[chromium-slot]` grant for exact-head `pnpm install --frozen-lockfile && pnpm check` and `@arcward/tool-bench` `test:browser` (`17/17`).
