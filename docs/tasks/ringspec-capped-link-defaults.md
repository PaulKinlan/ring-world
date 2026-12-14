---
id: ringspec-capped-link-defaults
title: "A shared closed-cylinder link gets the generator and light its strips need"
milestone: M6
wave: 6
package: packages/ringspec
owns:
  - packages/ringspec/src/cylinder.ts
  - packages/ringspec/src/cylinder.test.ts
  - packages/ringspec/src/generate.ts   # capped defaults for generator, light scheme and lightSources only
  - packages/ringspec/src/index.ts      # additive exports only
  - packages/render/src/sky/oneill.ts   # keeps its own copy of the rule, exported for the parity test only
  - packages/render/src/sky/oneill.test.ts   # parity test with the ringspec rule only
  - apps/web/src/app.ts                 # keep ?gen=ring-v1 on capped links only
  - apps/web/src/app.test.ts            # capped-link round trip only
  - apps/web/vite.config.ts             # ringspec cylinder module in the boot group only
  - packages/worldgen/src/features/experiences/golden.test.ts   # the capped Option B digest only
  - docs/design/36-oneill-cylinders.md  # example links and the "what a capped link gets" paragraph
depends_on: [contract-cylinder-light-sources]
critical_path: false
size: S
design: [36-oneill-cylinders.md, 07-world-addresses.md]
---

## Goal

Two paths build a closed cylinder today. The preset switcher (`?flags=oneill-cylinder&cylinder=…`,
`buildOneillCylinderRingSpec` in render) sets the world generator and the physical light sources.
A plain world link such as `/r/<name>?ends=caps&bands=6`, which design 36 gives as its example,
goes through `@arcward/ringspec`, which sets neither: the window strips get the open-ring generator
and the light is the ring's scheme, on an orbital day that equals one spin (about two minutes on a
3 km cylinder). Make the plain link build the same kind of world.

## Produces

- `packages/ringspec/src/cylinder.ts`: `cylinderGeneratorFor(bands)` (banded or habitat
  generator), `cylinderDayClock`, `cylinderSourcesFor(radius, clock, bands)` and
  `cylinderLightSourcesFor(spec)`: one rule for both paths.
- In `ringSpecFromSeed`, for `ends: 'caps'` only: the generator from the strips unless the
  overrides name one; the class's built (`artificial`) light unless the overrides name a scheme;
  `lightSources` from the strips. Size stays drawn from the name, as before.
- Render keeps its own copy of the rule (so the page's boot chunk does not pull in ringspec), held
  equal to ringspec's by a parity test.
- A capped spec always names its generator, even `ring-v1`, and the page keeps `?gen=ring-v1` on
  capped links, so an explicit choice survives generate, serialise and reopen (review of PR 5946).

## Definition of done

- Open rings are bit-for-bit unchanged (no `lightSources`, same fingerprints and goldens).
- Tests: a bare banded link gets `oneill-banded-v1`, built light and sun through 6 windows; a
  continuous one gets `oneill-habitat-v1` and an axial lamp; explicit overrides win; presets
  match the switcher's sources.
- Design 36's example link uses a neutral name and the switcher link.

## Out of scope

Changing how a cylinder's size is drawn; turning anything on by default.
