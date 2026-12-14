# 36. O'Neill cylinders: parametric closed habitats

Status: **implemented architecture** (accepted scope in
`../decisions/2026-12-09-oneill-cylinder-first-version.md`, linked to `#2219`). Open rings stay
the default; closed cylinders share the same rotating-surface physics (`01-physics-and-scale.md`)
and sector coordinates (`07-world-addresses.md`) with closed end caps and optional window strips.

## Core idea

An open ring is a finite-width cylinder bordered by rim walls of height `rimWallHeightM` along
`±widthM / 2`. A closed O'Neill cylinder uses the same cylindrical frame (`radiusM`, `widthM`,
`circumferenceM`, `gravityG`, `spinMps`, `rotationS`), spin kinematics
(`v = sqrt(g * r)`, `T = 2 * pi * r / v`), and surface area (`A = 2 * pi * r * w`), with two
boundary parameters selecting how the cylinder closes and lights its interior:

- **`ends` (`RingEnds = 'rim' | 'caps'`, default `'rim'`):** `'rim'` keeps the untouched open
  ring with vertical rim walls; `'caps'` closes both `±widthM / 2` ends with full-radius
  end-cap discs (`rimWallHeightM = radiusM`).
- **`bands` (`number`, default `1`):** `1` gives continuous terrain around the entire `360°`
  circumference (Option A continuous-land habitat); an even integer in `[2, 12]` splits the
  circumference into `bands / 2` alternating land strips and transparent window strips (Option B,
  with `bands = 6` giving the three land strips and three `60°` window strips of a classic
  Island Three cylinder).
- **`generator` (`WorldGeneratorId`, default `'ring-v1'`):** selects `'ring-v1'` on open
  rings, `'oneill-habitat-v1'` on continuous-land closed cylinders, or `'oneill-banded-v1'` on
  banded habitats (`packages/core/src/ring-spec.ts`).

When `ends`, `bands`, or `generator` match their defaults (`'rim'`, `1`, `'ring-v1'`), both
`@arcward/ringspec` and `@arcward/address` omit them so existing open-ring specs, fingerprints,
`ringKey` hashes, and `/r/<ring>` URLs remain bit-for-bit identical.

## Contract, quantisation, and physics rules

Defined in `@arcward/core` (`packages/core/src/ring-spec.ts`) and enforced in `@arcward/ringspec`
(`packages/ringspec/src/{constants,generate,presets,validate}.ts`):

| Property | Open ring (`ends: 'rim'`) | Closed cylinder (`ends: 'caps'`) |
| --- | --- | --- |
| Circumference quantum | `CIRC_QUANTUM_M = 262,144` m | `CYLINDER_CIRC_QUANTUM_M = 4,096` m (`64 * TILE_BASE_M`, exact level-0..6 & level-5 `2,048` m shard wrapping) |
| Radius range | Class `radiusM` range | `CYLINDER_RADIUS_RANGE_M = [1,000, 100,000]` m |
| Axial length (`widthM`) | Class `widthM` range | `CYLINDER_WIDTH_RANGE_M = [2,000, 500,000]` m |
| End boundary | Rim walls (`rc.rimWallHeightM`, >= 12 scale heights) | Closed end caps (`rimWallHeightM = radiusM`) |
| Land/window layout | Continuous land (`bands` omitted / `1`) | Option A (`bands: 1`) or Option B (`even 2..12`, max `MAX_CYLINDER_BANDS = 12`) |
| Interior star placement | Per class (`starInside` allowed) | Classes with `starInside: true` automatically swap to an external-star class |

## Shipped scale presets (`@arcward/ringspec`)

| Preset key | Variant | Scale (`C` / radius × length) | Gravity / ocean | Strip layout |
| --- | --- | --- | --- | --- |
| `cylinderPresets.islandThree` | Option A closed habitat | `C = 20,480` m (`~3.26 km` radius × `32 km` length) | `1 g`, `0.25` ocean | Continuous land (`bands: 1`, `oneill-habitat-v1`) |
| `cylinderPresets.islandThreeBanded` | Option B banded habitat | `C = 20,480` m (`~3.26 km` radius × `32 km` length) | `1 g`, `0.25` ocean | 3 land + 3 window `60°` strips (`bands: 6`, `oneill-banded-v1`) |
| Large long-span preset (`packages/ringspec/src/presets.ts`) | Large long-span closed habitat | `C = 49,152` m (`~7.82 km` radius × `50 km` length) | `0.7 g`, `0.35` ocean | Continuous land (`bands: 1`, `oneill-habitat-v1`) |

## World addresses (`@arcward/address`, see section 07)

World URLs under both `/r/<ring>` and `/w/<ring>` carry closed-cylinder configuration as
optional query parameters in canonical override order (`class`, `radius`, `width`, `light`, `day`,
`g`, `ocean`, `star`, `ends`, `bands`, then sorted `flags`):

- **`?ends=rim|caps`**: selects end-cap geometry. Default `rim` is omitted from `overrides` and
  formatted links. Malformed or non-matching tokens are dropped safely while preserving the place.
- **`?bands=<1 | even 2..12>`**: selects continuous (`1`, omitted as default) or even strip count
  (`2, 4, 6, 8, 10, 12`). Odd, non-integer, negative, zero, or out-of-range (`> 12`) values are
  dropped on parse and omitted on format.
- Example canonical link: `/r/glasshouse?ends=caps&bands=6`. Parsed overrides flow straight
  through `buildRing` -> `ringSpecFromName` so URL links regenerate matching cylinders reliably.
- **What a capped link gets (`packages/ringspec/src/cylinder.ts`, `#5944`):** Both a plain
  `/r/<name>?ends=caps` link and the preset switcher share one rule (`cylinderGeneratorFor`,
  `cylinderDayClock`, `cylinderSourcesFor`, `cylinderLightSourcesFor`): a closed cylinder selects
  `'oneill-banded-v1'` when `bands >= 2` or `'oneill-habitat-v1'` for continuous land unless an
  override names a generator, selects the class's built `'artificial'` light scheme unless an
  override names one, and attaches physical `lightSources` matching its strips (`sun-through-windows`
  or `axial-line`). Explicit overrides still win, and `@arcward/address` keeps `generator=ring-v1`
  in the link when `ends=caps` so reopening a `?gen=ring-v1` / `?generator=ring-v1` capped link keeps
  its generator and `ringKey`, while open rings remain bit-for-bit unchanged.
- **Preset switcher links** (`?flags=oneill-cylinder`) pick a reference preset by name, for
  example `/r/glasshouse?cylinder=banded-cylinder&flags=oneill-cylinder,cylinder-light-sources`
  (`closed-cylinder`, `banded-cylinder`, `deep-cylinder`, `topopolis`, `open`).

## Rendering and worldgen integration

1. **Analytic sky and end-cap discs (`packages/render/src/sky/oneill.ts`):** Helpers `ringEndsOf`,
   `isCappedCylinder`, and `windowBandPairCount` encode `SKY_ENDCAP_SENTINEL = -1` (Option A) or
   `-(1 + pairs)` (Option B) into sky uniforms so both M1 `SkyPass` and M1.5 `HifiSkyPass`
   intersect camera rays with the two closed end-cap discs and shade mirror/window sunlight.
2. **Cylinder-scoped weather, transit, models, and surface effects:** Under Option B
   (`oneill-banded-v1`), window strips mask solid terrain while land strips host worldgen models
   (`packages/worldgen/src/models/option-b.ts`), transit hubs and undercroft routing
   (`packages/worldgen/src/transit/option-b.ts`), local weather profiles
   (`packages/worldgen/src/weather/profiles.ts`), and dedicated render passes such as end-cap veil
   and mirror glint.
3. **Frame budgets:** All cylinder rendering uses raw WebGPU and respects the frame budgets
   defined in `@arcward/core` (`08-performance-and-observability.md`). What only a cylinder draws
   has its own lines, `CYLINDER_GPU_BUDGETS_MS` (task `contract-cylinder-gpu-budgets`):

   | Tier | End caps (share of `sky`) | Window strips (share of `terrain`) | Cylinder effects | Paid by |
   | --- | --- | --- | --- | --- |
   | laptop | 0.15 ms | 0.1 ms | 0.2 ms | frame headroom |
   | hero | 0.2 ms | 0.15 ms | 0.4 ms | `clouds` (1.4 -> 1.0 ms) |

   Provisional until measured on real GPUs (task `cylinder-gpu-measure`); both cylinder flags stay
   off by default until they hold.
