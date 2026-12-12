# 2026-12-11: fauna-glb-override-pipeline (#5230)

Antigravity (`render-trees`, Gemini). Part 4 of the 4-part Hybrid Fauna Epic
(decision `2026-12-11-fauna-quality-hybrid-and-glb-slot.md`). Purely additive
drop-in `.glb` import + runtime override pipeline with `+0 B` cold boot when no
`/assets/models/fauna/manifest.json` assets are present.

## What was built

- `tools/models/src/fauna-import.ts`, `fauna-import.test.ts`, and `tools/models/src/index.ts`:
  - `parseStandardGlbNodes`, `buildFaunaGlb`, `importFaunaGlbBytes`, `importFaunaModelToDir`,
    `parseFaunaImportCliArgs`, and `runFaunaImportCli`.
  - Parses standard glTF 2.0 binary `.glb` scenes (multi-node TRS/matrix transforms, negative-det
    winding reversal, missing normals/UVs synthesis, `u8`/`u16`/`u32` or non-indexed primitives),
    normalizes to canonical fauna frame (`+x` forward, `+y` lateral, `+z` up, `bodyLength = 1.0`,
    grounded `minZ = 0` for `grazer`/`burrower`, centered `Z` for `glider`/`shoaler`/`construct`),
    maps canonical `0..7` fauna material slots (`body..trim`) and `0..5` locomotion `partId`s into
    `_MASKS.a` (with spatial fallback for single-mesh creatures), simplifies 3 progressive LODs
    (`[2800, 500, 180]`), bakes AO/edge-wear via `bakeMasks`, validates via `decodeModelGlb`, and
    writes `<faunaDir>/<slug>/<slug>.<sha8>.glb` + `SOURCE.md` + `fauna/manifest.json`.
- `packages/render/src/fauna/glb-override.ts` and `glb-override.test.ts`:
  - `decodeFaunaGlbOverride` (`FAUNA_OVERRIDE_VERTEX_FLOATS = 12` `posTone, normPart, uvAoMat` and
    legacy `8`-float mode) decodes runtime `.glb` files via `readModelGlb`, unpacks octahedral normals
    (`octDecode`), preserves canonical `0..7` materials, AO, and `0..5` `partId`, normalizes to 3
    `FaunaMeshRange` LODs, and flips majority-CCW outward meshes once into `FaunaPass` clockwise
    winding (`frontFace: 'cw'`).
  - `createFaunaOverrideStore` provides an allocation-free slot cache keyed by plan/planId with
    `applyToPass(target)` matching `FaunaPass.setPlanOverride(planId, mesh | null)` (`#5229`).
- `apps/web/src/fauna/fauna-models.ts` and `fauna-models.test.ts`:
  - Strict Layer-7 lazy loader (`sanitizeFaunaModelsBaseUrl`, `resolveSafeFaunaModelUrl`,
    `parseFaunaModelsManifest`, `loadFaunaModelOverrides`, `attachFaunaModelsBridge`) performing
    zero boot fetches until `ensureLoaded()`, validating relative `.glb` paths & 4 MiB ceiling,
    cancelling non-OK response streams cleanly (`res.body?.cancel?.()`), failing silently on 404 or
    empty manifests, and aborting cleanly on `stop()`.

## Scope & layer boundaries

- Strictly confined to `#5230`-owned files; zero edits to `#5228` (`fauna/{types,meshes,fauna.test}.ts`)
  or `#5229` (`fauna/{fauna.wgsl,pass,batch,pass.test,pass.browser.test}.ts`) or `packages/core`.

## Checked

- Cross-package smoke check (`buildFaunaGlb` -> `decodeFaunaGlbOverride` -> `createFaunaOverrideStore`):
  passed cleanly (`8 verts, 12 vertexFloats, 3 LODs, bounds [-0.5,-0.2,0]..[0.5,0.2,0.3]`).
- Full off-GPU `pnpm check --strict --browser=none` run executed on commit prior to draft PR.
