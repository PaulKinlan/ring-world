# Ring class ranges, draw weights and rim wall rule

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul, 2026-12-08 (decision card: "As proposed: 30% great, rest spread"); proposed by Claude (Opus 5.5), task content-ring-classes

## Context
Design section 01 gives one worked size per ring class; 02 says which day and night
schemes each class may use; 03 gives gravity 0.3 g to 1.5 g. Generation (task
`ringspec`) needs ranges, weights and a rim wall height, which no design section sets.

## Decision
The numbers live in `packages/content/src/ring-classes/*.json`:

| Class | Radius | Width | Gravity | Rim walls | Draw weight | Light (weight) |
| --- | --- | --- | --- | --- | --- | --- |
| great | 10 to 750 million km | 0.8 to 2.4 million km | 0.6 to 1.2 g | 1,000 to 2,000 km | 0.30 | squares (1) |
| orbital | 0.8 to 4 million km | 2,000 to 12,000 km | 0.5 to 1.3 g | 250 to 1,200 km | 0.25 | orbital 0.85, artificial 0.15 |
| tuned | 30,000 to 500,000 km | 5,000 to 40,000 km | 0.4 to 1.5 g | 260 to 1,000 km | 0.20 | orbital 0.8, artificial 0.2 |
| small | 2,000 to 15,000 km | 150 to 600 km | 0.5 to 1.5 g | 210 to 500 km | 0.15 | orbital 0.6, artificial 0.4 |
| bishop | 500 to 2,000 km | 200 to 800 km | 0.7 to 1.2 g | 150 to 300 km | 0.10 | orbital 0.5, artificial 0.5 |

- The great ring radius range is where each star class gives Earth's sunlight
  (sqrt(L) AU, from a red dwarf at 0.005 L to a white star at 25 L), so the radius can
  follow the star (03).
- Rim walls are at least 12 atmospheric scale heights at the class's lowest gravity
  (8.5 km / g each), so the air above the wall top is under 1/100,000 of the floor's.
- Artificial light becomes more likely the smaller the ring (02).
- Squares day length 12 hours to 8 days, 8 to 40 plates; artificial day 4 to 48 hours;
  orbital day is the rotation period.
- Sector edges are whole multiples of 262,144 m: about 10,000 km on great rings (07),
  1,049 km on orbitals and tuned rings, 262 km on small and bishop rings.

## Consequences
Orbital-lit small and bishop rings have days of 20 minutes to 3 hours (the physics of
02 option B), shorter than the "4 hours to weeks" in 03's table; that table needs a note.
All numbers are data, so changing them is a one-file edit, and the tests say if the
change breaks a rule.
