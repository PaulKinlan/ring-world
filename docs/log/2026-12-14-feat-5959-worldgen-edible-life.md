# 2026-12-14 — worldgen-edible-life (#5959)

Author: [antigravity opus-5.5-high]. Task: `docs/tasks/worldgen-edible-life.md` (Wave 47, M5
Survival). Owns `packages/worldgen/src/life/edibility/**` plus one additive re-export line in
`packages/worldgen/src/index.ts`.

## What was built

- `edibility.ts`: `Edibility { part, food, risk, needsCooking }`, `edibilityOf(spec, speciesId)`
  and `ringEdibility(spec)` (a per-spec cache of every species in the ring's tree of life plus the
  arrival province's assemblage).
  - Edibility comes only from traits and the species' own seed (`deriveSeed(sp.seed,
    'edibility')`). No name lists anywhere.
    - **Flora and producers.** The part depends on surface, habitat and size: glassy surfaces
      give resin or nothing; wall life gives root or leaf; sea life gives leaf; large plants give
      fruit or resin; everything else gives fruit, leaf or root.
    - **Animals.** Grazers, browsers and filter feeders are the safe-ish animal foods. Predators
      are risk 1. Scavengers and decomposers are risk 2, or not food at all.
    - **Never food:** drifters and pollinators.
  - The ring's strangeness raises the share of risky species: stranger rings have stranger
    chemistry.
  - **Arrival guarantee.** The arrival province is the province at the ring origin, the default
    arrival point. If its assemblage has fewer than `MIN_ARRIVAL_SAFE_FOODS = 3` safe foods, its
    most abundant members are softened to risk 0, skipping drifters and anything that is not
    food. The guarantee is deterministic: same seed, same softened set.
- `water-safety.ts`: `WaterSafety = 'safe' | 'filter' | 'salt' | 'foul'`, `classifyWater` (pure)
  and `waterSafetyAt(spec, s, u)`.
  - `waterSafetyAt` reads the existing `createWater` field (cached per ring context) and
    `climateInto`, then hashes a 256 m patch so neighbouring pools agree.
  - Rules:
    - seas are `salt`; groundwater is `safe`;
    - moving water is `safe`, except hot, dry trickles, which are `filter`;
    - lakes trend to `filter` as the province gets hotter;
    - hot, dry, still pans can go `foul`, and very dry basins go `salt`;
    - no water at all is `foul`.
- `edible-near.ts`: `edibleNear(spec, s, u, radiusM, out: EdibleHit[]): number`, allocation-free
  once warm.
  - Probes five points: the centre and ±radius in s and in u.
  - At each probe it samples the province, then reads a per-province candidate list (the
    assemblage intersected with edibility, at most 64 provinces cached).
  - Plant foods are gated by `plantCover` at the probe.
  - Results are deduped by species and insertion-sorted: safest first, then food × abundance ×
    cover, then id.
  - Why the assemblage and not `speciesDensity`: `speciesDensity` calls `groundAndWaterAt` for
    every species at every probe, and that is far over the 0.1 ms budget. The assemblage plus
    `plantCover` gives the same answer to "what grows here" at a fraction of the cost.
- `public.ts`: re-exports. `index.ts` was regenerated with the exports tool (one line added).

## Tests (`edibility.test.ts`, 7 tests, node project)

1. **Same seed, same answers.** Two independently built specs per golden preset give equal maps
   and equal arrival provinces.
2. **Every ring with life has ≥3 safe foods in the arrival province.** Checked on 35 rings: the
   five golden presets, plus six other ring names on each preset.
3. **Seas classify as `salt`.** On `small` and `great`, `waterSafetyAt` is `salt` everywhere the
   water field reports sea.
4. **Still water in hot provinces trends to `filter`.** The `filter` share of lake patches rises
   from 0 at 8 °C, through 18 °C and 26 °C, to 1 at 34 °C. Running water and groundwater stay
   `safe`. Dry basins are `salt` and hot, dry pans are `foul`. Results wrap around the ring.
5. **Traits and seed, never names.** A renamed species gives the same edibility. Drifters and
   pollinators are never food. Stranger rings make the same life riskier.
6. **`edibleNear` behaviour.** It refills the caller's hit objects in place, dedupes, sorts
   safest first, stays within the radius, and is deterministic across specs.
7. **Bench.** Uses `measureBudget` with the Rule 9 ten-times ceiling.

## Measurements

- `edibleNear(..., 100 m)`, warm, 200 queries along s on `great`, laptop, `measureBudget`
  normalised time: **7.4–26.7 µs/query** across runs against the **100 µs** budget. Separate probe runs across the five golden
  rings gave 8–68 µs/query.
- Water scan of 400 × 41 samples per golden preset:
  - every sea sample was `salt`;
  - rivers and streams were `safe`;
  - lakes were a mix of `safe` and `filter`.

## Safe foods near the arrival point of each golden ring

The arrival point is the ring origin. All five arrival provinces have 12-member assemblages.
"Cook" means `needsCooking`.

| Ring | Safe foods in the arrival province (risk 0) | `edibleNear(0, 0, 100 m)` |
| --- | --- | --- |
| bishop | 5: l5-v1-blue-shelf fruit 0.39; l5-v0-blue-shelf fruit 0.43; l1-v0 animal-product 0.55 cook; l11-v0 animal-product 0.52 cook; l3-v1 animal-product 0.76 cook | 4 hits, 3 safe |
| great | 5: l10-v1-stillwater-pans root 0.55 cook; l10-v0-stillwater-pans fruit 0.38; l5-v0 resin 0.33; l13-v1 leaf 0.28; l1-v0 animal-product 0.77 cook | 7 hits, 5 safe |
| orbital | 5: l12-v1-stillwater-pans fruit 0.38; l2-v0 leaf 0.39; l1-v0 animal-product 0.7 cook; l4-v1 animal-product 0.71 cook; l10-v1 animal-product 0.68 cook | 5 hits, 3 safe |
| small | 3: l16-v1-needle-sea leaf 0.34 cook; l16-v0-needle-sea leaf 0.21 cook; l8-v1 root 0.55 cook | 6 hits, 3 safe |
| tuned | 6: l0-v0-needle-sea resin 0.34; l0-v1-needle-sea leaf 0.38; l3-v0 leaf 0.38; l4-v0 leaf 0.29; l6-v0 animal-product 0.73 cook; l13-v0 animal-product 0.8 cook | 8 hits, 6 safe |

`small` (strangeness 0.96) is the only ring where the arrival guarantee did any work. It has
fewer than three safe foods before softening.

## Flag

The task asks for the work to be switched on behind `?flags=survival` "where visible". Nothing in
this task is visible on its own: it is a pure worldgen query layer with no render or UI. The
consumers that make it visible (`content-survival-items`, `sim-survival-ladder`) will read it
behind `?flags=survival`. With the flag off, nothing calls these functions, so `main` is
unchanged.

## Not touched

- `species.ts`: its `SurvivalHooks` placeholder stays as it is.
- `survival-profile/**` (#5958).
- The context, water, caves, hull, placement, models, transit and climate folders, which are owned
  elsewhere.
- `docs/tasks/worldgen-edible-life.md`.
