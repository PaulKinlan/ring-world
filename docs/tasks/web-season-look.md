---
id: web-season-look
title: "Send the season look to the renderer, and add it to the year dial"
milestone: ideas
wave: 28
package: apps/web
owns:
  - apps/web/src/season-look/**
  - apps/web/src/year-scrub/sampler.ts
  - apps/web/src/year-scrub/render-bridge.ts
depends_on: [worldgen-season-look, render-season-look]
critical_path: false
size: M
design: [62-the-land-through-the-year.md, 59-watch-a-year-pass.md, 61-ring-time.md]
---

## Goal

Behind `?flags=season-look`, the game works out the season look at the camera's place from the
time being shown and sends it to the renderer, so the land changes through the year. G9's year
dial (`year-scrub`) gets the land change through the same numbers.

## Consumes

`seasonPlaceInto`, `seasonLookInto`, `deriveSeasonCycle` (`worldgen-season-look`);
`Renderer.setSeasonLook`, `seasonLookChannel`, `blendSeasonLook` (`render-season-look`); the
view's time and position as `apps/web/src/year-scrub/sampler.ts` reads them; the lazy render
bridge pattern (`apps/web/src/<feature>/render-bridge.ts`, port `__arcwardSeasonLookPort`).

## Produces

- Flag file `apps/web/src/flags/web-season-look.ts` registering `season-look`, off by default.
- `apps/web/src/season-look/`: samples at most once a second (and on teleport or ring
  change), eases between results over a few seconds, sends to the render worker; sends neutral
  and stops when the flag is off.
- The year dial's keyframes carry the season look; its render bridge blends it with
  `seasonLookChannel`, so the preview holds and restores it like the weather.
- Rule kept from design 59: neither part sends the sim anything or writes storage.

## Steps

1. Tests first: sampler gives the expected look for a fixed ring, place and time; easing; flag
   off sends neutral once; year keyframes contain the look and the bridge sanitises it.
2. Bridge and boot; year dial keyframes; flag file; `pnpm --filter @arcward/web flags:doc`;
   keep the Flag Hub and render pass flag rows in step.

## Definition of done

Tests pass; checked on the Cloudflare preview with
`/r/amber-hollow?flags=season-look,year-scrub,photo-mode`: the year dial shows trees, grass and
ground changing; screenshots in `docs/log/ui/`; `pnpm check` passes; design 59 "What the year
does not change yet" updated.

## Out of scope

The pass shader work (the three pass tasks); water ice; default-on (needs Paul's try).
