# 47. Bring your own hardware (idea W7)

Status: **being built.** MIDI is built behind `?flags=midi-instruments`: `input-midi`
(`packages/input/src/midi`) and `web-midi-instruments` (`apps/web/src/midi-instruments`,
log `docs/log/2026-12-11-web-midi-instruments.md`). The keyboard plays a stand-in stone
tone and lights the stones' screen markers; the real echo stone voice and the 3D stones
are a follow-up. The stick profile is built (`input-flight-stick`,
`packages/input/src/flight-stick`, log `docs/log/2026-12-11-input-flight-stick.md`): the
game's pad code ignored sticks before, because they have no standard mapping. `web-flight-stick`
(`apps/web/src/flight-stick`, flag `flight-stick`, log
`docs/log/2026-12-11-web-flight-stick.md`) flies the Flycycle and Ship from it and adds a
"Flight stick" section to the controls guide. All four tasks are built, both flags off by
default. **No real MIDI keyboard or flight stick has been tried yet**: everything was
tried with virtual devices, and each issue carries a request for a real one.
Idea W7 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

Plug in a MIDI keyboard and the echo stones near you answer to its keys, in the ring's own scale. Plug in a flight stick and throttle and the Flycycle and Ship fly from them, with the axes mapped sensibly from the start and changeable.

## How it works

- Two separate, small features, each behind its own flag.
- MIDI: Web MIDI gives note on and note off. Notes are mapped onto the tones the echo stones already make (`packages/sim/src/echo-stones`, `packages/audio`), snapped to the ring's scale so anything played sounds right. Chrome asks the player for permission the first time; we ask only when they press "Connect a keyboard".
- Flight stick: most sticks and throttles already appear through the Gamepad API, which the game reads today. So the first step is a stick profile for the Gamepad path: recognising a stick, mapping roll, pitch, yaw twist and throttle, dead zones and curves. WebHID is used only for devices the Gamepad API does not show, and only if a tester has one.
- Both go through `packages/input` as new sources of the existing actions, so craft and audio code do not change.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/input`: actions and bindings, gamepad support.
- `packages/sim/src/echo-stones`, `apps/web/src/echo-stones`: the instrument that exists.
- `apps/web/src/craft`, `flight-deck`: what a stick would drive.

## Limits and risks

- Niche: few players own either device. Each is small, and neither touches the default page.
- No agent has a MIDI keyboard or a stick. Tests use recorded input; a person has to try the real thing.
- Wind chimes do not exist as an instrument yet. This design maps MIDI to echo stones; chimes join when they exist.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| HW1 | WebHID for sticks | Not unless a real stick fails to appear as a gamepad |
| HW2 | Record what is played | No. Later, with echo stone compositions |

## Flag and tasks

Flag: `?flags=midi-instruments` and `?flags=flight-stick`. 4 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `input-midi` | `packages/input` | S | 1 | MIDI keyboards as an input source |
| `web-midi-instruments` | `apps/web` | S | 1 | Play echo stones from a MIDI keyboard |
| `input-flight-stick` | `packages/input` | S | 1 | Flight stick and throttle profile on the Gamepad path |
| `web-flight-stick` | `apps/web` | S | 1 | Fly craft with a flight stick |

## When

Group 1, "now": needs nothing that is not already on the default page. Tasks in an earlier group can start earlier, as the table shows.
