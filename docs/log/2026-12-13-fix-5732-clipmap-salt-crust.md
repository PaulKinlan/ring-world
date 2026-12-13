# 2026-12-13 — Fix #5732: Use `salt-crust` (`11u`) Instead of `bark-smooth` (`9u`) in `terrain-clipmap-fs.wgsl` `sandOverride`

- **Issue:** `#5732` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-5732-clipmap-salt-crust`
- **Agent:** `[antigravity gemini-flash-next]`
- **Scope:** `packages/render/src/terrain-clipmap/terrain-clipmap-fs.wgsl`, `packages/render/src/terrain-clipmap/terrain-planner.test.ts`, and this log (`3` files).

## Root Cause

`packages/render/src/terrain-clipmap/terrain-clipmap-fs.wgsl` computed `sandOverride` in both `tcEvaluateFarFallback` (`L83`) and `tcEvaluateNearTintFallback` (`L336`) with:

```wgsl
let sandOverride = materialId == 1u && surfaceMat.layerIds.x != 4u && surfaceMat.layerIds.x != 9u;
```

In `packages/render/src/terrain/materials/manifest.ts` (`SURFACE_INDEX`), index `9` is `'bark-smooth'`, whereas `'salt-crust'` is index `11`. Because of the wrong index, `salt-crust` terrains under `materialId == 1u` triggered `sandOverride` (`0.12` tint blend and `0.90` roughness clamp) instead of retaining their salt-crust surface tint and roughness.

## Fix & Regression Coverage

- Updated both `sandOverride` guards in `packages/render/src/terrain-clipmap/terrain-clipmap-fs.wgsl` (`L83` and `L336`) from `!= 9u` to `!= 11u`.
- Added a TDD regression test in `packages/render/src/terrain-clipmap/terrain-planner.test.ts` validating both `f32` and `f16` `buildTerrainClipmapShaderWgsl()` outputs emit `2` `sandOverride` guards against `SURFACE_INDEX.sand` (`4u`) and `SURFACE_INDEX['salt-crust']` (`11u`) and `0` references to `SURFACE_INDEX['bark-smooth']` (`9u`).

## Verification

- TDD red -> green on `pnpm --filter @arcward/render exec vitest run src/terrain-clipmap/terrain-planner.test.ts` (`1/1` file, `5/5` tests passed).
- Off-GPU strict workspace check (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): recorded on the Draft PR comment.
