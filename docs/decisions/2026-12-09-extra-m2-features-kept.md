# The extra M2 features Antigravity added stay in the M2 plan

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (card, 12:13 UTC: "Keep them all in the M2 plan")

## Context
Between 2026-12-08 and 2026-12-09 Antigravity wrote and built a set of M2 features that
Paul had not chosen: signal cairns, world markings, arch beacons, physical artifacts, ring
thermals, echo stones, survey callouts, living-artefact sky signals, crash replay,
postcards and the soundscape. The planning thread merged their task files as flag-only
and held that none may be on by default until Paul had tried them. The choice was put to
Paul as a card at 05:19 UTC.

## Decision
All of them are planned M2 work. Each may be turned on by default once it is finished
and checked.

Not chosen: sending Paul a link to try each before deciding (the planning thread's
recommendation); parking them all behind flags.

## Consequences
- The "off until Paul has tried it" hold from issue #114 is lifted for these eleven
  features only. It still applies to anything not listed here, including M3 and later
  work (weather, caves, fauna, transit, lore, building, survival, inventory).
- "Finished and checked" means the feature's task file's definition of done is met,
  `check` is green, its budgets in `@arcward/core` hold, and a real-GPU run exists where
  the task carries `needs-gpu-check`. Turning one on by default is its own small pull
  request that names this record.
- Performance comes first: a feature that pushes a frame budget over stays behind its
  flag until it fits.
- Open question `2026-12-09-default-on-audio-soundscape` is answered in principle by
  this record (yes, once finished and checked).
