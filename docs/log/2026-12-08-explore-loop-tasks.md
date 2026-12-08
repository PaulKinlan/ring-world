# 2026-12-08: explore loop broken into tasks (M1.6), and open ring classes checked

Planning thread (Claude). Paul has stood on M1 and chosen the first ring, which was the
condition in plan section 18 for breaking down the explore loop.

## Explore loop: seven tasks, milestone M1.6 "Something to find"

From design 20 and decisions `2026-12-08-explore-reward-survey-and-travel` and
`2026-12-08-first-person-camera`.

| Task | Wave | Package | What |
| --- | --- | --- | --- |
| `contract-explore` | 5 | core | Feature, atlas and waypoint types; messages; `genSectorFeatures` job |
| `address-feature-names` | 5 | address | `featureName(kind, nameSeed)` |
| `worldgen-notable-features` | 6 | worldgen | Ranked features per sector, and near the player |
| `app-atlas-store` | 6 | apps/web | Atlas kept in the browser between visits |
| `sim-atlas` | 7 | sim | Discoveries, waypoints, survey names what it hits |
| `app-sector-link-landing` | 7 | apps/web | A sector link lands in front of its best feature |
| `ui-atlas-and-waypoints` | 8 | ui | Named readout, markers, toast, atlas panel |

None of them touches `packages/render`, so they can run beside the M1.5 graphics and water
work. The milestone name M1.6 says only that these tasks were written after M1.5's; whether
they run beside M1.5 or after it is Paul's choice (asked as a card).

Left out on purpose, each needing something that does not exist yet: survey upgrades and
transit stations (builders' sites, 13), life and sky-event discoveries (12, 23), water
features in the ranked list (after `worldgen-water-carve`), photo mode (CL3 open), naming
discoveries (CL2 open).

Assumptions made, to be corrected in the task if wrong: features are landforms and vistas
only for now; walking-scale features sit on a grid of about 250 m (two minutes' walk is
about 170 m at 1.4 m/s, so most points have one in reach); the atlas is per ring and per
browser; sim decides what counts as discovered.

## Open-ended ring classes: already true as built, no task

Plan section 18 listed "open-ended ring classes in the address and ring spec" for M1.5.
Checked against main:

- `core`: `RingClass` is `KnownRingClass | (string & {})`, so any id type-checks.
- `content`: a class is one JSON file in `packages/content/src/ring-classes/`.
- `address`: `?class=` accepts any well-formed name; `radius` and `width` work without one.
- `ringspec`: an unknown class falls back to the drawn one and the address is corrected; a
  radius without a class picks the class that fits.
- `ui`: the ring picker lists the classes from content.

Adding a sixth class is a content pull request. What is not done is a class whose shape
differs (not a ring): that is design, not this item.
