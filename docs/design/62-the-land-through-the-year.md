# 62. The land through the year: one season look for trees, grass, ground and water

Status: **planned, nothing built.** Paul chose "Plan it now" on a card on 2026-12-12 00:18 UTC
(`docs/decisions/2026-12-12-plan-the-land-through-the-year.md`). Written by Claude Code
in the thread "Build watch a year pass". It comes from issue #5103, found while building idea
G9 (59). Tasks and order: "Tasks" below and `docs/plan/2026-12-11-ideas-schedule.md`.

## The problem

The sim has seasons (12, decision `2026-12-08-seasons-and-migrations`), but nothing drawn on
the ground depends on them. Trees, ground cover, terrain and water look the same on every day
of the year. The only season inputs in the renderer are the pollen and spore motes
(`EcologyPass.setEcologyState`) and the weather (`WeatherPass.setWeatherSample`). So the
year dial of G9 changes the weather and the motes, and the valley never greens, browns and
whitens; the Living Ring (M3) has the same gap in the normal game.

## What the player gets

Walk the same valley on different days and it is a different place: fresh green and flowers
in spring, deep green in summer, amber and bare branches in autumn, snow on the flats and on
the trees in winter, with the snow line coming down the mountains and going back up. Turning
G9's year dial shows all of it.

## The idea: one season look, read by every pass

One small set of numbers, the **season look**, describes how the land looks today at the place
being viewed. It goes into the frame uniforms that every pass already binds
(`FrameUniforms` in `packages/core/src/frame-uniforms.ts`, the same way `wind` and `artDials`
do), so:

- each pass reads it in its shader with no new binding and no new pass;
- nothing is re-uploaded when it changes (terrain tiles keep their baked palette; the season
  is an overlay in the shader), so it can fade smoothly every frame;
- the season preview (59) needs exactly one channel for the whole land, on one renderer setter.

Two `vec4<f32>` are added at the end of `FrameUniforms` (132 floats become 140):

| Field | Meaning | Neutral |
| --- | --- | --- |
| `season.x` leaf | Leaf on deciduous plants, 0 bare to 1 full | 1 |
| `season.y` turn | Autumn colour, 0 green to 1 fully turned | 0 |
| `season.z` snow | Snow lying on open flat ground, 0 none to 1 deep | 0 |
| `season.w` dry | Dryness of grass, 0 lush to 1 straw | 0 |
| `seasonExtra.x` bloom | Flowering, 0 none to 1 peak | 0 |
| `seasonExtra.y` | sin of the season phase | 0 |
| `seasonExtra.z` | cos of the season phase | 1 |
| `seasonExtra.w` | Snow line shift in metres (negative is lower) | 0 |

**The neutral value is today's look, pixel for pixel.** With the flag off the renderer writes
the neutral value, so no golden image moves until the flag is on.

## Where the numbers come from

A pure function in worldgen, `seasonLookInto(cycle, timeS, place, out)`, turns the season
cycle and the climate at a place into the season look. The place is the camera's place: its
mean temperature, wetness and ground height (`climateInto`, 23) and the seasonal forcing
(`evalSeasonForcing`). Rules, all smooth, all from the current time alone:

- Local temperature `T` = the place's mean temperature plus the seasonal temperature delta.
- **leaf** follows the forcing's growth scale, coming after the warming in spring and
  falling after the cooling in autumn.
- **turn** rises as growth falls while leaves are still on, and is gone once they fall.
- **snow** grows as `T` drops below about +1 °C where the place is wet enough, full by about
  −4 °C. It is a function of today, not of snowfall history (choice SL1), so the preview, a
  reload and a shared world all agree without saving anything.
- **dry** rises with heat and low seasonal wetness.
- **bloom** peaks in mid spring while growth is rising.
- **snow line shift** lowers the province's snow line by the seasonal cooling divided by the
  lapse rate (6.5 °C per km), so mountains whiten from the top down.

Rings with weak seasons (artificial light, some orbitals) get values near neutral and need
nothing special. The function is deterministic (detmath) and tested with golden values per
ring class.

**As built (`worldgen-season-look`, #5206):** `seasonPlaceInto(ctx, sNorm, uNorm, groundM, out)`
reads `climateInto` into a reusable scratch sample and stores `{ tempC, wetness, groundM }`.
`seasonLookInto(cycle, timeS, place, out)` evaluates `evalSeasonForcing(cycle, timeS, 1, scratch)`
using `@arcward/detmath` (`dsin`, `dcos`, `smoothstep`, `clamp`), zero per-call heap allocations:

- **Season strength:** weighted smoothstep of cycle amplitudes (`0.60 * smoothstep(2.2, 6.5, tempAmpC) + 0.30 * smoothstep(0.14, 0.28, insAmp) + 0.10 * smoothstep(0.10, 0.22, wetAmp)`), keeping weak-season / artificial-light rings within `0.05` of neutral.
- **Leaf:** phenology lags forcing by `pi/6` rad (`30°`, 1/12 year) so flush follows warming and shedding follows cooling; cold dormancy gates deciduous drop by winter trough `meanTempC - tempAmpC` (`4..18 °C`) and lagged temperature (`-1..10 °C`).
- **Turn:** `seasonStrength * coldDormancy * smoothstep(0.10, 0.85, -phaseCos) * smoothstep(-0.65, 0.15, -phaseSin) * smoothstep(0.05, 0.45, rawLeaf)`.
- **Snow:** `seasonStrength * smoothstep(-1.0, 4.0, -localTempC) * smoothstep(0.12, 0.38, seasonalWetness)` (starts below `+1 °C`, full by `-4 °C`, gated by wetness).
- **Dry:** `seasonStrength * smoothstep(14.0, 30.0, localTempC) * smoothstep(0.15, 0.72, 1 - seasonalWetness) * (1 - snow)`.
- **Bloom:** `seasonStrength * smoothstep(0.15, 0.85, phaseCos) * smoothstep(-0.35, 0.35, phaseSin) * smoothstep(2.0, 10.0, localTempC) * (1 - smoothstep(26.0, 36.0, localTempC)) * smoothstep(0.10, 0.35, seasonalWetness)`.
- **Snow line shift:** `(tempDeltaC / LAPSE_C_PER_M) * seasonStrength` (`LAPSE_C_PER_M = 0.0065 °C/m`), clamped to `±3000 m` by `sanitizeSeasonLook`.

The web app calls it at most once a second from the time being shown (so a Time panel
preview shows that time's season), eases between results, and sends the four plus four
numbers to the render worker through a small render bridge. G9's year dial adds the season
look to each keyframe and blends it like the weather.

## What each pass does with it

- **Trees.** Species gain a leaf habit (evergreen or deciduous) and an autumn colour in
  content. Deciduous leaves lerp to the autumn colour by `turn`, and thin out by `leaf` with a
  stable per-leaf hash (no flicker), down to bare branches. Evergreens keep their leaves and
  darken a little in winter. Up-facing canopy whitens by `snow`. Impostors do the same in their
  draw shader, so nothing is re-baked.
- **Ground cover.** Blades tint toward straw by `dry` and by low `leaf`; flower accents
  (`bloomAccent`, already packed per species) show by `bloom`; blades shorten and fade out
  under `snow` so the snow reads as lying on top.
- **Terrain.** The existing snow line (`surfaceMat` `snowLineM`) moves by the shift; open,
  flat ground gets a snow cover by `snow` through the existing `surfaceSnowFactor`, with
  slope and flatness masks so cliffs stay dark; grass material tints toward straw by `dry`.
  The CPU mirror (`terrain/materials/weights.ts`) and the snow altitude threshold in
  `terrain/pass.ts` stay in step.
- **Water.** Later (choice SL4): still water (lakes, ponds) freezes over in deep winter
  (`snow` high and cold): ice tint and roughness, no waves. Rivers do not freeze and water
  level does not change in the first version.
- **Others.** Blossom drift, the ecology motes, groves (56) and anything new can read the same
  numbers later, each in its own task.

## Budgets

- No new pass, no new binding, no tile re-upload.
- All shader terms together under 0.1 ms GPU at the laptop tier (measured per pass, recorded in
  each task's log, `needs-gpu-check` for the real-GPU number).
- The web bridge does under 0.05 ms of work a second.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| SL1 | Snow from today's temperature, or from snowfall history | Today's temperature and wetness: nothing to save, preview and shared worlds agree |
| SL2 | One season look per view, or per place on screen | Per view (the camera's place); altitude still matters through the snow line shift. Far provinces on the arch use the same look |
| SL3 | Species with no leaf habit | Count as evergreen (no change) until content gives them one |
| SL4 | Water in winter | Still water ices over, as a later task; no change of water level |
| SL5 | Autumn colours | Per species in content; a warm amber when a species has none |
| SL6 | Flag | `?flags=season-look`, off; on by default only after Paul has tried it |

## Tasks

Wave 28 (group 2, with the Living Ring) unless noted. One issue each.

| Task | Issue | Package | Needs |
| --- | --- | --- | --- |
| `contract-season-look` | #5204 | `packages/core` | |
| `worldgen-season-look` | #5206 | `packages/worldgen` | `contract-season-look` |
| `content-leaf-habit` | #5205 | `packages/content` | |
| `render-season-look` | #5207 | `packages/render` (renderer setter, shared WGSL, preview channel, workbench) | `contract-season-look` |
| `render-trees-seasons` | #5208 | `packages/render/src/trees` | `render-season-look`, `content-leaf-habit` |
| `render-groundcover-seasons` | #5209 | `packages/render/src/groundcover` | `render-season-look` |
| `render-terrain-seasons` | #5210 | `packages/render/src/terrain` | `render-season-look` |
| `web-season-look` | #5211 | `apps/web` (bridge, flag, year dial keyframes) | `worldgen-season-look`, `render-season-look` |
| `render-water-ice` (wave 30) | #5212 | `packages/render/src/water` | `render-season-look` |

The three pass tasks can run side by side once `render-season-look` has merged.
