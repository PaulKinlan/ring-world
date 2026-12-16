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
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none && node tools/check/src/cli.ts`: `pnpm check passed on 9cb990674 in 62 s` (`repo checks: passed in 9.5 s` `24/24`, `@arcward/web:test:node` `491/491` / `2,957/2,957`, `bundle-budget: passed`)

### Stage-2 (Chromium / GPU, merged `origin/main@25f9746b3`)

- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on code/test tree `014b06dfa`: `pnpm check passed on 014b06dfa in 114 s` (`repo checks: passed in 6.4 s` `24/24`, `@arcward/render:test:browser` `181 passed | 1 skipped (182)` / `566 passed | 1 skipped (567)` in `49.62s`, `bundle-budget: passed`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` on `014b06dfa`: `17/17` passed in `31.30s` (`7/7` low-res `apple · metal-3` visual reference comparisons passed: `ref-first-light` `0.02%`, `ref-from-the-ridge` `1.24%`, `ref-high-day` `0.97%`, `ref-into-the-ground` `0.06%`, `ref-into-the-star` `0.17%`, `ref-long-dusk` `0.04%`, `ref-under-the-plate` `0.03%`)
