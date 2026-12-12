# 2026-12-12 render-planted-groves-world, arch part (#5133)

Tool: Claude Code (Opus 5.5), project thread "Draw planted groves in the world". Finishes #5133
after the world part (PR 5146).

## What I did

Paul accepted decision `2026-12-11-groves-mark-the-arch` (2026-12-12 00:17 UTC): a full-grown
grove marks its own overview texel, not to scale. This wires `groveOverviewPatches` (marks on,
the default) into the overview upload.

- `apps/web/src/seed-carrying/arch-groves.ts`: `withArchGroves(ctx, band, plantings, timeS)`
  returns a copy of the band with the grove texels patched, or the band itself when no grove
  touches it. The base band is never changed: it is cached per ring, folded with inland water,
  tinted by the plants tinter, and written to OPFS.
- `apps/web/src/integration/worldgen-link.ts` (render worker): every overview upload goes
  through `withArchGroves` with the render worker's grove list (`renderGroves`, now exported
  from `@arcward/render`). When the list changes, only bands that have grove texels now, or
  had them before, are uploaded again; the rest are untouched. A `RingContext` is made only
  when the ring has plantings.

## Why whole bands, not sub-rectangles

The task file says sub-rectangle uploads. Three passes take the overview (`sky`, `hifi-sky`,
`horizon-skirt`), all through `uploadOverview(band)`, and the sky pass rebuilds its mip chain
on the CPU per upload. A sub-rectangle path would mean a new method in all three, outside this
task. Re-uploading the touched band (usually one) on a grove change (on plant, remove, look-ahead
change, and hourly) is the same path inland water already uses. Follow-up filed for a
`patchOverview` method if the hitch shows up on a real GPU.

## Tests

- `arch-groves.test.ts`: a full-grown grove changes texels in a copy, never alpha (water), and
  never the base band; no groves, a seedling, or a band of other rows give the band itself.
- `worldgen-link.test.ts`: setting a grove re-uploads exactly the one band it marks (a copy, the
  base stays all zero); removing it re-uploads the plain base band.

## Picture

`2026-12-12-render-planted-groves-arch/overview-before-after.png`: 33 × 17 overview texels of the
small amber-hollow ring round the best-fitting place on a lattice, before and after a grove
two months old. One texel is marked. This is the overview texture itself, not an in-game arch
render (software WebGPU in the container).
