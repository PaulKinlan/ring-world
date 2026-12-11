# 59. Watch a year pass (idea G9)

Status: **proposed design, nothing built.** Idea G9 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

Sit down somewhere with a view, open the time dial and turn it past the end of the day. The light wheels, then the valley greens, flowers, browns, whitens and greens again. Stop on any day of the year. Save the year as a short clip.

## How it works

- Photo mode already lets the player scrub the time of day for the picture without changing the world's clock. This extends the same viewing time across the year.
- Because seasons, plants and weather are functions of time, any day of the year can be drawn. What costs is redrawing season-dependent things quickly: plant state, snow and water levels.
- So the year is drawn as keyframes: 24 to 36 points around the year, each prepared in the background, with a cross-fade between neighbours as the dial moves. The dial feels continuous; the work is bounded.
- It is a view, not time travel. The world's clock, other players and the sim do not move. Vista hunts and migrations do not count anything seen this way.
- The clip uses the capture that exists (WebCodecs), stepping through the keyframes.

## What it builds on (checked on `main` at `4ae639e`)

- `apps/web/src/photo-mode` (time scrub), `feat-photo-mode-timelapse`, `apps/web/src/clip-capture`.
- Season phase in `packages/worldgen/src/weather` and `packages/render/src/ecology`.

## Limits and risks

- Needs the Living Ring on by default (#4853): without seasons there is nothing to watch.
- Preparing a keyframe regenerates plant state for the view; on Low quality fewer keyframes are used.
- Rapid whole-screen change is a comfort matter: with reduced motion the dial steps between keyframes without the fade and never auto-plays.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| YS1 | Where it lives | Inside photo mode, as a second ring on the time dial |
| YS2 | Auto-play a year | Yes, at a gentle fixed speed, off with reduced motion |

## Flag and tasks

Flag: `?flags=year-scrub`. 2 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `render-season-preview` | `packages/render` | M | 2 | Draw the view at any day of the year, from keyframes |
| `web-year-scrub` | `apps/web` | M | 2 | A year ring on the time dial, and the year as a clip |

## When

Group 2, "with the Living Ring": starts when M3 is on by default (issue #4853). Tasks in an earlier group can start earlier, as the table shows.
