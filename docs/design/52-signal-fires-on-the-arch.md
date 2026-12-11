# 52. Signal fires on the arch (idea G2)

Status: **proposed design, nothing built.** Idea G2 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

Build a fire and light it. Look up at night and your fire is a warm point on the arch above the place you lit it. So are everyone else's. Someone a quarter of the ring away sees yours and lights one in answer. Lines of fires along a coast or up a valley become a thing people do together.

## How it works

- A fire is a record: where, when lit, how long it burns. Whether it is alight is a function of time, so nothing ticks while nobody is there. Default burn: 12 real hours; feeding it adds time, up to a day.
- Near, it is a fire with light and sound. Far, it joins the points of light the sky arch already draws for cairns and beacons, and many fires close together merge into one brighter point, using the clustering that exists.
- Single-player version (now): your own fires on your own arch, kept in local saves. It already gives a way to mark where you have been that can be seen from anywhere.
- Shared version (with M4): fires are written through shared edits with a server-issued identity, and everyone on the ring sees them. A fire carries no text at all, which makes it the safest possible shared signal: there is nothing to moderate and nothing that could steer someone's AI sidekick.
- Limits: three fires alight per player at once; one per 50 m; none inside another player's building.
- This is what the presence panel should become: real light from real people, in place of the demo list that issue #4852 hides.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/sim/src/cairns`, `sim-signal-cairns`, `sky-arch-beacons`, `packages/render/src/signal-cairns`, `landing-beacons`: lights on the arch exist.
- `packages/render/src/shelter-hearth`: a near fire effect exists; reuse it.
- `apps/web/src/shared-edits`: how shared changes are written today.

## Limits and risks

- Too many fires could turn the arch into noise. Clustering, the per-player limit and the burn time keep it sparse.
- Shared fires wait for identity (#4859); until then they could be forged.
- HDR (design 42) will make fires on the arch brighter than intended unless they stay under the highlight threshold; they are set to sit just below it.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| SF1 | Burn time | 12 hours, feed to extend to 24 |
| SF2 | Colour | Warm by default; a ring's tone may tint it later |
| SF3 | Single-player version now | Yes |

## Flag and tasks

Flag: `?flags=signal-fires`. 4 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `sim-signal-fires` | `packages/sim` | M | 1 | Fires as records that burn as a function of time |
| `render-signal-fires` | `packages/render` | M | 1 | Fires near and far: flame on the ground, a point on the arch |
| `web-signal-fires` | `apps/web` | S | 1 | Build and light a fire; see your fires on the arch |
| `collector-signal-fires` | `apps/collector` | M | 3 | Shared fires: everyone on the ring sees them |

## When

Group 1, "now": needs nothing that is not already on the default page. Tasks in an earlier group can start earlier, as the table shows.
