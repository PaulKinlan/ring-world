# Should quality step down on compute pressure (task #4903)?

- Status: answered (see ../decisions/2026-12-20-no-pressure-governor.md)
- Asked: 2026-12-18 by Claude Code [claude], for `docs/design/45-cool-before-it-stutters.md` (CP1)
- Blocks: #4903 `web-pressure-governor`

## Context
A week of `web.pressure.*` data (`docs/log/2026-12-18-week-of-compat-and-pressure-data.md`):
in all 16 sessions with both signals, the first slow frame came at or before the first
high pressure reading. Pressure swings during loading and then settles; it never warned
ahead of a stutter.

## Options
a) **Drop the governor, keep recording.** Close #4903 as not planned; pressure stays a
   telemetry signal next to frame times.
b) **Drop the governor and stop recording.** Close #4903 and turn `web-pressure-signal`
   off by default.
c) **Build the governor anyway.** Start #4903 as designed.

## Recommendation
Option (a). The data says the rule would act after the stutter, not before; recording is
cheap and may show something on hotter, longer sessions later.
