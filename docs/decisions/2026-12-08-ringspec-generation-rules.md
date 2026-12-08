# Ring spec generation rules

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul, 2026-12-08 (decision card: "As proposed: balanced"); proposed by Claude (Opus 5.5), task ringspec

## Context
The `ringspec` task fixes the class draw, ranges, quantised circumference, spin and the
squares rule, all from content data. Several things a `RingSpec` holds have no design
section or content file behind them: how values are drawn, how the star and the ring
radius are coupled, the shadow plate geometry, seas, air, condition, how overrides are
corrected, and what the ring key hashes.

## Decision
- **One stream per field.** Each field draws from its own seed,
  `deriveSeed(seed, 'ringspec', <field>)`, so overriding one property never moves the
  others (setting `ocean` keeps the same air, gravity and condition).
- **Distributions.** Radius, width, star luminosity and day lengths are uniform in log
  space (their ranges span orders of magnitude); gravity, tilt, rim wall height, plate
  ring radius, air density and haze are uniform; plate count is a whole number, uniform.
- **Star and radius (03).** Where the star is inside the ring, the ring sits at Earth's
  sunlight: radius = sqrt(L) AU, then quantised, then L recomputed from the built
  radius (clamped to the star class's range). A given radius with no star picks a star
  class whose luminosity range fits it. A ring round its star orbits at sqrt(L) AU; that
  distance sets the star's disc.
- **Shadow plates (02).** Night is 35 to 55 % of each day; plate arc =
  2π × night fraction / count; the plate ring turns once in `count` days, so one plate
  passes per day; plate ring radius 5 to 25 % of the ring radius and at least 4 star
  radii, raised where needed so that each plate, seen from the ring, is at least twice as
  wide as the star's disc (every night is a full eclipse; found in review of PR #93).
- **Seas, air, condition.** Ocean 0.05 to 0.9 (mean of two uniforms, so middling seas
  are commonest); air density 0.7 to 1.3 of Earth's; haze 0.1 to 0.6; sky tint the
  Rayleigh colour with each channel jittered ±15 %. Condition: pristine 0.2, weathered
  0.45, failing 0.25, wrecked 0.1; artificial light works at 1, 0.9, 0.5, 0.2 of full
  for those conditions.
- **Corrections (07).** `corrected` holds every override that was passed, with the value
  actually built, and feeding it back builds the same ring. Unknown class or star: the
  drawn one. A light scheme the class does not offer: the class's most likely scheme
  (`squares` on a small ring becomes `orbital`). Numbers out of range: clamped to the
  class. NaN, infinite or non-positive sizes: the drawn value. A day length on an
  orbital ring: the rotation period (one rotation is one day). A radius with no class
  picks a class whose range holds it, else the nearest.
- **Ring key.** `gen:seed:hash`, where the hash is taken over the whole built spec except
  its display name. A spec does not record which values were overrides, so this is the
  form of "hash of the canonical overrides" that `ringKey(spec)` can compute: two specs
  share a key exactly when they describe the same ring.

## Consequences
The numbers live in `packages/ringspec/src/constants.ts`. They are world tuning, so they
could move into `@arcward/content` later (a content change plus a small ringspec change).
Any change to them changes generated rings and the golden file
`packages/ringspec/golden/ringspec.json`, which is allowed while the generator is `1-dev`.
