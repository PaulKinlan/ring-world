# 2026-12-09 — Align Newly Published 3D Flycycle (+z Nose) Straight Ahead in Chase View

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-flycycle-yaw-alignment`
- **Scope:** `apps/web/src/models/{packer.ts,packer.test.ts}`, `docs/log/2026-12-09-fix-flycycle-yaw-alignment.md`

## Problem Observed Live on Chrome Apple Metal 3 (`origin/main@e9cb42e3`)

Following `#1115` (`assets/models/craft/flycycle/flycycle.1e1e3804.glb`) landing on `main`, live Chrome Apple Metal 3 verification of `?flags=models,craft` showed the mounted 3D Flycycle rotated **90° sideways to the left** (profile view instead of rear chase view):
- `tools/models/generate/flycycle.ts` builds the Flycycle nose along `+z` (matching `ModelPass`'s `+z -> +s` forward axis directly).
- `tools/models/generate/personal-ship.ts` builds the Personal Ship nose along `+x` (requiring `yawOffsetRad = -Math.PI / 2`).
- `CRAFT_MODEL_PLACEMENT.flycycle` had pre-emptively set `yawOffsetRad: -Math.PI / 2` before `craft/flycycle` was published.

## Fix & Verification

- Set `CRAFT_MODEL_PLACEMENT.flycycle.yawOffsetRad = 0` in `apps/web/src/models/packer.ts` (keeping `ship.yawOffsetRad = -Math.PI / 2` untouched).
- Updated `apps/web/src/models/packer.test.ts` to assert `flycycle.yawOffsetRad === 0` alongside `ship.yawOffsetRad === -Math.PI / 2`.
- Verified live on Chrome Apple Metal 3 (`1440×900`, `?flags=models,craft`) that BOTH `Flycycle` and `Ship` point straight forward away from the chase camera (`nose ahead`, `twin thruster pods facing rear`, `0` errors), plus `node tools/check/src/cli.ts`, `biome`, `tsc`, `vitest`, and `vite build`.
