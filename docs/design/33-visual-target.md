# 33. Visual target and art direction

Paul's direction (2026-12-08): the concept sketches are too low fidelity. Arcward is a
universe people should love walking around and exploring, so the graphics have to be
incredible, in the class of No Man's Sky. He accepts the complexity this adds. This
section says what "incredible" means here, in terms an agent can check; section 34 says
how the renderer gets there inside the performance budget.

No Man's Sky is the **quality bar**, not a look to copy: rich light, dense life, strong
silhouettes, painterly but believable colour, and a world that keeps producing views
worth stopping for. Our own look comes from what is unique to a ring: the arch, the
flat endless ground, the star that does not behave like a planet's sun, and provinces
that are deliberately strange (15).

## The bar, in one paragraph

Standing anywhere on a ring, a screenshot taken without composing it should be worth
sharing. Light is the first thing you notice: low star, long soft shadows, sunlit haze,
backlit leaves, clouds with bright tops and dark undersides that cast shadows on the
land. The ground is never a flat colour: there is detail at every distance, from grass
blades and pebbles at your feet, to forest canopy at a kilometre, to blue ridges at
fifty, to the arch climbing out of the haze and narrowing overhead. Nothing pops, swims
or shimmers when you walk.

## Decisions this rests on

- **Hero tier on gaming GPUs, scaled on laptops** (decision
  `2026-12-08-visual-quality-tiers`, Paul): the full look is designed for a mid-range
  gaming GPU at 1440p and 60 frames per second. Laptops with integrated GPUs get the
  same art at lower settings and a lower internal resolution, upscaled, still at 60.
  The minimum-hardware decision of 2026-12-07 stands.
- **Hybrid surfaces** (decision `2026-12-08-hybrid-surface-textures`, Paul): a small
  library of scanned CC0 surfaces (rock, sand, soil, bark, moss, ice) used as greyscale
  detail, normal and roughness maps, tinted and mixed per province by generation.
  Colour always comes from the world, so provinces stay alien and varied.
- Earlier decisions still hold: first person only, performance first with a frame
  budget, Chrome first, deterministic generation, province strangeness varies per ring,
  plausible then beautiful (0011).

## Ten pillars

Each pillar has a check that can be judged from a screenshot or a short capture. The
benchmark views in "Reference views" below are where they are judged.

| # | Pillar | What it means | Check |
| --- | --- | --- | --- |
| 1 | **Light first** | Physically based sun and sky light from one model of the air (34). Colour of light changes with the star's height, the haze and the ring class. | Same scene at four star heights reads as four moods, not one image tinted. |
| 2 | **Air you can see** | Aerial perspective on every pixel, in-scatter towards the star, light shafts through cloud gaps and canopies, the arch fading into the haze at its base. | No visible seam where geometry ends and sky begins; distance is readable from colour alone. |
| 3 | **Clouds are weather, not a texture** | Volumetric cumulus and layered cloud with silver linings, dark bases and real shadows on the ground, moving with the weather function (23). | Cloud shadows visibly cross the land; clouds sit in front of distant mountains. |
| 4 | **Ground with depth** | Terrain shaped by erosion-like noise, with layered strata, scree, ledges and gullies; material blends by slope, height, moisture and province. | Up close, the ground shows detail at three scales (pebble, clump, slope). |
| 5 | **Life everywhere** | Dense ground cover, flowers in drifts, forests with understorey and edges, from footstep to kilometres (12, 15). | Bare ground is a choice of the province, never a rendering limit. |
| 6 | **Scale cues at every distance** | Things of known size from 1 m to 100 km: grass, rocks, trees, ridges, cloud towers, the arch, the rim walls. | In any outdoor view, at least three distances carry objects of known size. |
| 7 | **The ring is the sky** | The arch, rim walls and star drawn from the same world as the ground, never a backdrop (04). | Pointing at the arch tells you what is there; it changes with time of day. |
| 8 | **Water that holds the sky** | Reflections of the arch and the land, depth colour, foam, wet edges (35). | A still lake doubles the arch. |
| 9 | **Stable image** | No shimmer, swimming, popping or noise in motion; temporal anti-aliasing and fades on every level-of-detail change. | A 10 s walking capture with no visible pops at normal speed. |
| 10 | **Readable and kind** | Strong silhouettes and value grouping; a dial for haze, bloom and grain; a flash limit (30). | The scene still reads in greyscale; no element flashes above 3 Hz. |

## Art direction

### Light and colour

- **Golden hour is the default mood**, because it is where light reads best. On orbital
  and tuned rings it comes twice a day; on great rings it is the shadow-plate dusk (02),
  which can last a long time, so provinces under long dusks are a feature.
- **Warm light, cool shadow.** Shadows take the sky colour; the star's colour comes from
  its class (02) and from the air it crosses. Never neutral grey.
- **Three values, not ten.** Each view groups into a light, a mid and a dark mass.
  Haze, fog and cloud shadow are the tools that group them.
- **Saturation is spent carefully.** Province colour (15) is loud by design; light and
  haze keep it from turning into noise. The far distance is always calmer than the near.
- **Tone mapping is filmic** (ACES-like, with a gentle grade), exposure adapts to the
  light falling on the ground, and bloom is subtle except around the star.

### Shapes

- Silhouettes are bold: dome trees, needles, mesas, banded ridges, cloud towers.
- Landforms come from province operators (15), with erosion-shaped detail inside
  them. Nothing reads as raw noise.
- Every view has a focal thing to walk to (15, rule 4).

### Materials

- Physically based (base colour, roughness, normal, ambient occlusion), lit by the same
  star and sky everywhere.
- Close-up detail from the scanned library, tinted by the province palette; far-off
  surfaces resolve into their average colour, never into tiling.
- Foliage is translucent: leaves glow when the star is behind them.

## Reference views

These are the benchmark views the renderer is judged on, and the bench scenes for
GPU checks (plan section 13). Each is a world address, a time and a camera, so that
any change can be compared before and after.

1. **First light**: standing at a forest edge, star low behind you, the arch climbing
   out of the haze ahead.
2. **Into the star**: the same place turned round, backlit canopy and grass, star
   behind cloud.
3. **High day**: noon on open downs, cumulus shadows crossing the land.
4. **Long dusk**: the land in shadow, the arch still lit overhead.
5. **From the ridge**: a kilometre up, a valley, a lake, distant ranges fading to blue.
6. **Under the plate** (great ring): the shadow-plate edge moving across the land.
7. **Into the ground** (16): a cave mouth, then a lit cave.

`demos/proof-of-look/` implements views 1 to 5 as a real WebGPU scene, to show the bar is
reachable in a browser. Its README records what it showed and what it did not.

## What we will not do

- Copy No Man's Sky's art, creatures, palettes or interface.
- Fake the arch with a skybox, or fake distance with a painted backdrop.
- Hide limits with fog thicker than the province calls for.
- Ship effects that do not fit the integrated-GPU tier at a lower setting; every
  effect has a cheaper version or an off switch (34, quality levels).

## Open points

- **V1.** Which reference view is the "box art" view used to judge the first look of M1.5.
  Recommendation: First light, on a tuned or orbital ring.
- **V2.** How painterly to go: physically based with a grade (recommended), or a
  stronger stylised look. To judge from the proof-of-look demo.
