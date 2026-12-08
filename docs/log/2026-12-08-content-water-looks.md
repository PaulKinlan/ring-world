# 2026-12-08 content-water-looks (#320)

Tool: Claude Code (Opus 5.5), project thread "Define water looks per province".

## What I did

- `packages/content/src/schemas/water-look.schema.json`: fields `key`, `name`,
  `absorptionPerM`, `scatterRGB`, `foamRGB`, `roughness`, `emissiveRGB`, `waveScale`,
  `note` (all required, linear RGB, no extra fields).
- `packages/content/src/water/*.json`: eight looks, the seven the task names
  (`default`, `clear-teal`, `turquoise-shallows`, `silt-brown`, `peat-black`,
  `mirror-still`, `glow-green`) plus `glacier-milk` for Blue shelf's cyan melt lakes (15).
  Each `note` gives the source or reasoning. Clear-water absorption starts from pure
  water (Pope & Fry 1997: about 0.34, 0.056, 0.009 per m at 650, 550, 450 nm); stained
  waters (silt, peat) lose blue fastest instead; only `glow-green` is emissive.
- `packages/content/src/water/{types,load,index}.ts`: loader (folder scan, sorted by key),
  `validateWaterLooks` (schema, unique keys, file name = key, a `default` exists, every
  province style's `waterLook` resolves), `resolveWaterLook`.
- Package index: `waterLooks()`, `waterLookFor(provinceStyleKey)` (falls back to
  `default`), `validateWater()`; `validate()` now includes the water checks.
- Province styles: new optional `waterLook` field in the schema and `ProvinceStyleData`,
  set on all six shipped styles. These files are outside the task's `owns` glob but the
  task's Produces section asks for exactly this change.

## Which look each style uses (content choice, easy to change)

| Style | Look | Why (15) |
| --- | --- | --- |
| banded-reach | turquoise-shallows | "turquoise water" |
| bloom-downs | silt-brown | lowland downs, slow muddy streams and ponds |
| blue-shelf | glacier-milk | "unnatural cyan melt lakes" |
| needle-sea | turquoise-shallows | shallow turquoise sea over pale sand |
| redwold | clear-teal | "teal water" |
| stillwater-pans | mirror-still | mirror water that reflects the arch; `waveScale` 0 |

`peat-black` and `glow-green` have no style yet; they are for Glow fen and later marsh
themes. The existing `paletteOffsets.water` tints on styles are left alone: they tint the
far-away surface material in M1, and render-water can drop them once it uses these looks.

## Checks

- `pnpm vitest run` in `packages/content`: 3 files, 41 tests pass (new
  `src/water/water.test.ts`: schema keywords supported, all files valid, required looks
  present and sorted, clear water red > green > blue absorption, only glow looks emit,
  every style resolves, default fallback, and negative cases for each validation rule).
- `pnpm check`: typecheck and lint pass everywhere; the only failures are browser tests in
  ringspec, sim, worldgen, render and web, which cannot launch Chromium in this container
  (Playwright wants build 1255). Content has no browser tests; CI runs them.

## Left for later

- Shaders that use these looks: `render-water`.
