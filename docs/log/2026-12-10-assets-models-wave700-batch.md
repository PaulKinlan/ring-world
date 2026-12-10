# 2026-12-10 — Batch-Publish 8 Wave 700 Procedural 3D Runtime GLBs (`49 -> 57` models)

- **Author:** `[antigravity gemini-4-neon]` (`scale-specs`)
- **Branch:** `antigravity/assets-models-wave700-batch`
- **Scope:** Strictly `assets/models/**` (updated `manifest.json` + 8 model folders with `.glb` & `SOURCE.md`) + this log file (zero edits to generators, `packages/**`, or `pnpm-lock.yaml`).

## Published runtime GLBs (`49 -> 57` committed models)

1. **`ruin/badlands-hoodoo-shrine`** (`tools/models/generate/badlands-hoodoo-shrine.ts`, `buildBadlandsHoodooShrineModel`)
   - `assets/models/ruin/badlands-hoodoo-shrine/badlands-hoodoo-shrine.1a7bc71e.glb` (`342,176 B`, `12,276` verts, 3 LODs `[4092, 3000, 600]`) + `SOURCE.md`
2. **`station/glacial-lagoon-pier`** (`tools/models/generate/glacial-lagoon-pier.ts`, `buildGlacialLagoonPierModel`)
   - `assets/models/station/glacial-lagoon-pier/glacial-lagoon-pier.57101bbe.glb` (`499,160 B`, `17,760` verts, 3 LODs `[5920, 5000, 1000]`) + `SOURCE.md`
3. **`station/oneill-mirror-pylon`** (`tools/models/generate/oneill-mirror-pylon.ts`, `buildOneillMirrorPylonModel`)
   - `assets/models/station/oneill-mirror-pylon/oneill-mirror-pylon.a3f0b3f9.glb` (`461,720 B`, `16,320` verts, 3 LODs `[5440, 5000, 1000]`) + `SOURCE.md`
4. **`station/arch-transit-gate`** (`tools/models/generate/arch-transit-gate.ts`, `buildArchTransitGateModel`)
   - `assets/models/station/arch-transit-gate/arch-transit-gate.54ac90d3.glb` (`468,276 B`, `16,572` verts, 3 LODs `[5524, 5000, 1000]`) + `SOURCE.md`
5. **`station/canyon-wind-spire`** (`tools/models/generate/canyon-wind-spire.ts`, `buildCanyonWindSpireModel`)
   - `assets/models/station/canyon-wind-spire/canyon-wind-spire.8027bbe1.glb` (`528,176 B`, `18,876` verts, 3 LODs `[6292, 5000, 1000]`) + `SOURCE.md`
6. **`ruin/cloud-botanical-dome`** (`tools/models/generate/cloud-botanical-dome.ts`, `buildCloudBotanicalDomeModel`)
   - `assets/models/ruin/cloud-botanical-dome/cloud-botanical-dome.aa68b588.glb` (`347,792 B`, `12,492` verts, 3 LODs `[4164, 3000, 600]`) + `SOURCE.md`
7. **`station/aurora-sensor-array`** (`tools/models/generate/aurora-sensor-array.ts`, `buildAuroraSensorArrayModel`)
   - `assets/models/station/aurora-sensor-array/aurora-sensor-array.bf7ca034.glb` (`537,852 B`, `19,248` verts, 3 LODs `[6416, 5000, 1000]`) + `SOURCE.md`
8. **`ruin/delta-reed-pavilion`** (`tools/models/generate/delta-reed-pavilion.ts`, `buildDeltaReedPavilionModel`)
   - `assets/models/ruin/delta-reed-pavilion/delta-reed-pavilion.f7b41c52.glb` (`496,928 B`, `18,228` verts, 3 LODs `[6076, 3000, 600]`) + `SOURCE.md`

## Verification

- `pnpm models check`: **PASS (`57 models`)**
- `node tools/check/src/cli.ts`: **PASS (`17/17`, incl. `pr-quality-guards`)**
- `@arcward/render` Node Vitest (`src/models/glb-wasm.test.ts`, `src/models/pass.test.ts`): **PASS (`2/2` files, `11/11` tests, `828 ms`; WAT/WASM GLB decoder matches TS fallback across all 57 committed `.glb` assets)**
