# 59. Watch a year pass (idea G9)

Status: **built behind `?flags=year-scrub`, off by default** (`render-season-preview` #4949, `web-year-scrub` #4950). See "As built" below; read "What the year does not change yet" before judging the look. Idea G9 of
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

## As built: the renderer part (#4949, 2026-12-11)

Code: `packages/render/src/season-preview/`. Workbench: `packages/render/workbench/season-preview.html`.

- `SeasonPreview` has `prepare(dayOfYear)`, `ready(dayOfYear)`, `show(dayA, dayB, mix)`, and
  also `pump()` (one slice of keyframe work, called once a frame), `leave()`,
  `invalidate()`, `setReducedMotion()` and `destroy()`. A year is `daysPerYear` days, given
  by the caller; days wrap.
- A keyframe is the *state* the season-dependent passes are fed on that day, not a picture.
  Fading is done on that state, so everything stays alive during the fade (rain still falls,
  motes still drift) and showing costs no GPU time of its own: the passes that already draw
  simply draw with other inputs. The measured CPU cost of one `show` is in the log.
- Each input is a **season channel**. Two exist, for the two season inputs the renderer has
  today: the ecology state (`EcologyPass.setEcologyState`: season phase, growth, wetness,
  damage) and the weather sample (`WeatherPass.setWeatherSample`: rain or snow, how much,
  temperature, cloud, wind). The passes have no getter, so a channel wraps the setter on
  that one pass object: it remembers the latest normal value, holds normal values back
  while the preview is up, and hands the latest one to the pass on `leave()` (`channel.normal` reads it). No pass was
  edited.
- What a day looks like is not decided in the renderer (it may not import worldgen). The
  caller gives each channel a `sample(dayOfYear)` function; the web app will answer it from
  worldgen's weather and season. A sample may answer "not known yet", which keeps the
  keyframe pending, so answers can arrive from another thread.
- `show(d, d, 0)` passes the keyframe itself to the pass with no arithmetic, so with
  today's date it is the normal frame exactly (tested on pixels). At any other mix numbers
  fade linearly, the season phase and storm bearing take the short way round, and rain
  turns to snow through a dry moment so the amount falling never jumps.
- With reduced motion `show` steps to the nearer keyframe: no fade.
- Keyframes: 24 on the laptop tier, 36 on hero (`seasonKeyframeCountForQuality`), 12 offered
  for the lowest preset; at most 48 held, the oldest not on screen dropped first.
- Preparing is cut into slices of 2 ms a frame. A channel with heavy work stops at the
  deadline and carries on next frame. Today's two channels take microseconds; the slicing is
  there for the channels below.

### What the year does not change yet

Trees, ground cover, terrain and water have **no season input** in the renderer today: leaf
colour, snow lying on the ground and water level do not depend on the date anywhere, in the
preview or in the normal game. So turning the dial changes the weather (rain, snow, cloud,
mist) and the pollen and spore motes, and on tilted orbital rings the light when the web app
also moves the viewing time, but the valley does not yet green, brown and whiten. That needs
season inputs on those passes (issue #5103); each then joins the preview as one more
channel, with no change to `SeasonPreview`.

Planned 2026-12-12 (Paul's card "Plan it now"): design
[62](62-the-land-through-the-year.md) gives the land one shared season look in the frame
uniforms; `web-season-look` adds it to the year dial as one channel.

## As built: the dial and the clip (#4950, 2026-12-11)

Code: `apps/web/src/year-scrub/`, flag file `apps/web/src/flags/web-year-scrub.ts`.

- **Where it is (YS1).** Photo mode's time control is a slider in a drawer, not a round
  dial, so the year is a second slider in the same drawer: a "Year" row with the date, the
  slider, and three buttons, "Play the year", "Save the year" and "Back to today". Outside
  photo mode a small "Sit and watch the year" button sits with the other play controls: it
  lets go of the pointer, opens photo mode and puts the keyboard on the year slider.
- **The dial counts from today.** 0 is today, halfway is half a year on, the end is today
  again. Today is always a keyframe, and at 0 the preview lets go altogether, so there is
  no jump on the way in or out.
- **The date.** A year is one season cycle of the ring (`deriveSeasonCycle`), often only a
  few ring days long. The label names the part of the season and, when the year has two or
  more days, the day: "Midsummer, day 2 of 7". At 0 it starts with "Today:".
- **Keyframes.** 24, one every 15 degrees of year. On first use the page works out each
  day's state where the player stands (`sampler.ts`: `evalSeasonForcing` for growth and
  wetness, `weatherInto` for the weather at that game time) and posts the list to the render
  worker over a private port. The worker side (`render-bridge.ts`) owns the `SeasonPreview`.
  Keyframes are worked out again after 60 s or 500 m, but never while a preview is up.
- **It is a view (the rule from design 61).** The feature sends the sim nothing: no
  `setTime`, no time scale. It writes no storage. So the world's clock, real ring time,
  vista hunts, journeys and laps cannot be affected; a test holds this. Photo mode's own
  time-of-day slider is untouched and still works as before.
- **Leaving.** Closing photo mode, changing ring or stopping the flag ends the preview and
  returns the dial to today.
- **Auto-play (YS2).** One year in 36 seconds. With reduced motion the button is disabled
  and says why, the slider snaps to keyframes and the renderer is told not to fade.
- **The clip.** "Save the year" turns the year once over 12 s at 30 frames a second through
  `clip-capture` (WebCodecs; MediaRecorder as the fallback) and downloads
  `arcward-year-<ring>.webm`. The dial then goes back to where it was.
- **Not done:** the sun's own seasonal path on tilted orbital rings is not previewed,
  because that would need the previewed clock; and see "What the year does not change yet".

