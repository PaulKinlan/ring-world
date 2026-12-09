# Fix O'Neill Island Three cloud deck exceeding cylinder radius (`fitCloudLayerToRadius`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/fix-oneill-island-three-cloud-deck`

## What I Found (Live Chrome Apple Metal 3 Audit)
While auditing newly merged `?flags=oneill-cylinder` on `origin/main` (`4b186107`) at `1440×900` on real Chrome Apple Metal 3:
- **`?flags=oneill-cylinder&cylinder=rama&t=0.42` (`R = 8,000 m`, `h = 4,800 m`):** Rendered crisp spoked end-cap framed inside a clean ring of volumetric clouds (`60 fps`, `0` HUD overlaps, `0` errors).
- **`?flags=oneill-cylinder&cylinder=island-three&t=0.42` (`R = 3,200 m`, `h = 2,200 m`):** Greeted the viewer with a 100% solid blurry brown fog wall because `STAND_IN_LAYER` (`baseM = 1,500 m`, `topM = 4,000 m`) exceeded Island Three's entire cylinder radius (`topM = 4,000 m > R = 3,200 m`), extending past the spin axis and burying the `h = 2,200 m` axial camera inside opaque cloud soup.

## What I Changed
- `packages/render/src/clouds/model.ts`: added `CLOUD_CYLINDER_MAX_TOP_FRAC = 0.5` and pure zero-allocation `fitCloudLayerToRadius(baseM, topM, ringRadiusM, out)` scaling `baseM`/`topM` proportionally only when `topM > 0.5 * ringRadiusM`.
  - Open rings (`R >= 200 km`) and Rama (`R = 8,000 m`, `0.5 * R = 4,000 m`) remain 100% bit-exact unchanged.
  - Island Three (`R = 3,200 m`) scales `1,500–4,000 m` proportionally to `600–1,600 m`, keeping clouds cleanly above the terrain floor and well below the `h = 2,200 m` axial view corridor.
- `packages/render/src/clouds/pass.ts`: updated `#sanitizedLayer(ring)` so both volumetric cloud raymarch (`CloudsPass`) and `CloudShadowMap` automatically use the radius-fitted layer.
- `packages/render/src/clouds/model.test.ts`: added unit tests covering open rings, Rama invariance, Island Three proportional scaling (`600–1,600 m`), and degenerate radius guards.

## Verification
- `node tools/check/src/cli.ts`: PASS (`14/14`)
- `biome check packages/render/src/clouds/model.ts packages/render/src/clouds/pass.ts packages/render/src/clouds/model.test.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS (`0` errors)
- `pnpm --filter @arcward/render exec vitest run src/clouds/model.test.ts src/clouds/model-guards.test.ts src/clouds/lifecycle.test.ts`: PASS
- Live Chrome Apple Metal 3 (`1440×900`, inspected by eye): `01-island-three-after.png` (`err: 0`, brown cloud soup completely eliminated, `gpu.clouds` dropped from `0.33 ms` to `0.15 ms`) & `02-rama-after.png` (`err: 0`, Rama unchanged).
