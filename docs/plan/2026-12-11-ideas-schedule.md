# Schedule for ideas W1 to W10 and G1 to G10

- **Status:** proposed, for Paul to review and edit. Nothing in it is built.
- **Date:** 2026-12-11
- **Author:** Claude Code (Fable 5.2), thread "Plan and schedule all W and G ideas"
- **Asked for by:** Paul (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`)
- **Extends:** `2026-12-09-future-milestones.md`. It does not change the milestone order.

## In one page

Twenty ideas came out of the gap audit (`docs/reviews/2026-12-11-gap-audit-and-ideas.md`). Nineteen now have a design section (42 to 60) and tasks; VR (W3) stays with the feasibility study in section 41 and its open question. There are 64 tasks, one issue each, all behind flags.

The ideas are scheduled in four groups. A group is a wave number on the task board, chosen to be above every existing wave, so the rule "lowest wave first" in `AGENTS.md` keeps M3 and earlier work ahead of all of this.

| Group | Wave | Starts when | Tasks |
| --- | --- | --- | --- |
| 1. Now | 27 | Today. Needs only what is on the default page | 31 |
| 2. With the Living Ring | 28 | M3 is on by default (issue #4853), or the group 1 part it follows has merged | 23 |
| 3. With Shared Worlds | 29 | M4 starts and the server issues identities (issue #4859) | 6 |
| 4. Later | 30 | M6 planning, or the platform ships | 4 |

## Rules that keep M3 first

1. An agent takes an idea task only when no M3 turn-on work (issue #4853 and what it spawns) and no `main-red` fix is ready and unclaimed.
2. At most six idea tasks are in progress at once, taken in the order below (decision `2026-12-11-ideas-a-few-at-a-time`).
3. Every idea is flag-only. An idea goes on by default only after Paul has tried it, and that is recorded as a decision.
4. Group 2 tasks do not start before their gate even if their code dependencies have merged. The same holds for groups 3 and 4.
5. A task that needs a real screen, phone or device nobody has says so on its issue and waits there; it does not block the others.

## Order

Within a group, ideas are taken in this order. Tasks inside an idea follow their `depends_on`.

### Group 1: now (wave 27)

| Order | Idea | Design | Flag | Tasks in this group | Why here |
| --- | --- | --- | --- | --- | --- |
| 1 | W1 HDR sky | [42](../design/42-hdr-sky.md) | `hdr-sky` | `contract-hdr-output` (#4891), `render-hdr-output` (#4892), `render-hdr-tonemap` (#4893), `web-hdr-sky` (#4894) | Chosen first by Paul. Small, and it serves the first goal: grandeur |
| 2 | G3 First lap | [53](../design/53-first-lap.md) | `first-lap` | `sim-first-lap` (#4928), `web-first-lap` (#4929) | Cheapest goal for a new player; uses only what exists |
| 3 | G7 Vista hunts | [57](../design/57-vista-hunts.md) | `vista-hunts` | `worldgen-vista-hunt` (#4943), `sim-vista-check` (#4944), `web-vista-hunts` (#4945) | A reason to come back each day; uses only what exists |
| 4 | W8 Keep your world | [48](../design/48-keep-your-world.md) | `world-file` | `app-save-registry` (#4912), `app-world-file-format` (#4913), `web-world-file` (#4914) | Protects everything players make from here on |
| 5 | G1 Ring of the day | [51](../design/51-ring-of-the-day.md) | `ring-of-the-day` | `address-ring-of-the-day` (#4920), `web-ring-of-the-day` (#4921) | Single-player part: a new ring every day |
| 6 | G2 Signal fires on the arch | [52](../design/52-signal-fires-on-the-arch.md) | `signal-fires` | `sim-signal-fires` (#4924), `render-signal-fires` (#4925), `web-signal-fires` (#4926) | Single-player part: your own fires on the arch |
| 7 | W5 Cool before it stutters | [45](../design/45-cool-before-it-stutters.md) | `pressure-governor` | `web-pressure-signal` (#4902), `web-pressure-governor` (#4903) | Record first; act only if the data supports it |
| 8 | W2 Magic window | [43](../design/43-magic-window.md) | `magic-window` | `input-device-orientation` (#4895), `web-magic-window` (#4896) | Small; makes shared links better on phones |
| 9 | W10 Reach more machines | [50](../design/50-reach-more-machines.md) | `compat-request` | `web-compat-request` (#4918), `render-compat-audit` (#4919) | A probe and an audit; decides whether more is worth doing |
| 10 | W6 The ring keeps time while you are away | [46](../design/46-the-ring-keeps-time.md) | `ring-alerts` | `sim-upcoming-events` (#4904), `web-upcoming-panel` (#4905) | First half only: the in-game Upcoming list |
| 11 | W9 Field notes from a photo | [49](../design/49-field-notes-from-a-photo.md) | `field-notes` | `sim-field-note-facts` (#4915), `web-field-note-template` (#4916) | First half only: notes from templates |
| 12 | W7 Bring your own hardware | [47](../design/47-bring-your-own-hardware.md) | `midi-instruments`, `flight-stick` | `input-midi` (#4908), `web-midi-instruments` (#4909), `input-flight-stick` (#4910), `web-flight-stick` (#4911) | Small and niche; last in the group |

### Group 2: with the Living Ring (wave 28)

| Order | Idea | Design | Flag | Tasks in this group | Why here |
| --- | --- | --- | --- | --- | --- |
| 1 | G4 The arch telescope | [54](../design/54-the-arch-telescope.md) | `arch-telescope` | `worldgen-telescope-patch` (#4930), `render-arch-telescope` (#4931), `web-arch-telescope` (#4932) | Makes the sky the map; best once far places have weather |
| 2 | G9 Watch a year pass | [59](../design/59-watch-a-year-pass.md) | `year-scrub` | `render-season-preview` (#4949), `web-year-scrub` (#4950) | Shows off seasons as soon as they are on |
| 3 | G8 Follow the migration | [58](../design/58-follow-the-migration.md) | `follow-migration` | `worldgen-migration-journeys` (#4946), `sim-migration-journey` (#4947), `web-follow-migration` (#4948) | Gives the migrations a story |
| 4 | G6 Seed carrying | [56](../design/56-seed-carrying.md) | `seed-carrying` | `worldgen-planted-groves` (#4939), `sim-seed-carrying` (#4940), `render-planted-groves-arch` (#4941), `web-seed-carrying` (#4942) | Lets players change the living world |
| 5 | W6 The ring keeps time while you are away | [46](../design/46-the-ring-keeps-time.md) | `ring-alerts` | `collector-push-schedule` (#4906), `web-ring-alerts` (#4907) | Second half: notifications |
| 6 | W9 Field notes from a photo | [49](../design/49-field-notes-from-a-photo.md) | `field-notes` | `web-field-notes-model` (#4917) | Second half: the on-device model |
| 7 | W4 Screens in the world | [44](../design/44-screens-in-the-world.md) | `world-screens` | `ui-world-screen-surface` (#4897), `render-world-screens` (#4898), `web-world-screen-atlas` (#4899), `web-world-screen-transit-board` (#4900), `web-world-screen-cockpit` (#4901) | Tied to an origin trial; start when the first screen can be tried |
| 8 | G5 Repairs you can see from anywhere | [55](../design/55-repairs-you-can-see-from-anywhere.md) | `ring-repairs` | `contract-ring-faults` (#4933), `worldgen-ring-faults` (#4934), `light-ring-repairs` (#4935) | Foundations only: faults and fault-aware light |

### Group 3: with Shared Worlds (wave 29)

| Order | Idea | Design | Flag | Tasks in this group | Why here |
| --- | --- | --- | --- | --- | --- |
| 1 | G2 Signal fires on the arch | [52](../design/52-signal-fires-on-the-arch.md) | `signal-fires` | `collector-signal-fires` (#4927) | Shared fires: the real replacement for the demo presence list |
| 2 | G1 Ring of the day | [51](../design/51-ring-of-the-day.md) | `ring-of-the-day` | `collector-day-atlas` (#4922), `web-day-gallery` (#4923) | Shared atlas and gallery for the day's ring |
| 3 | G5 Repairs you can see from anywhere | [55](../design/55-repairs-you-can-see-from-anywhere.md) | `ring-repairs` | `sim-ring-repairs` (#4936), `collector-ring-repairs` (#4937), `web-ring-repairs` (#4938) | Repairs, alone and together |

### Group 4: later (wave 30)

| Order | Idea | Design | Flag | Tasks in this group | Why here |
| --- | --- | --- | --- | --- | --- |
| 1 | G10 The hull walk | [60](../design/60-the-hull-walk.md) | `hull-walk` | `worldgen-hull` (#4951), `sim-hull-walk` (#4952), `render-hull` (#4953), `web-hull-walk` (#4954) | First step off the ring; M6 |
| 2 | W3 Stand on the ring in VR | [41](../design/41-webxr-feasibility.md) | none | none yet | VR: waits on the open question in `docs/questions/2026-12-11-webxr-next-step.md` |

## Every idea at a glance

| Idea | Design | Tasks | Groups | Waits on |
| --- | --- | --- | --- | --- |
| W1 HDR sky | [42](../design/42-hdr-sky.md) | 4 | 1 | A person with an HDR screen for the by-eye check |
| W2 Magic window | [43](../design/43-magic-window.md) | 2 | 1 | A phone to try it on |
| W3 Stand on the ring in VR | [41](../design/41-webxr-feasibility.md) | 0 | 4 | Paul's answer to the WebXR question; the platform |
| W4 Screens in the world | [44](../design/44-screens-in-the-world.md) | 5 | 2 | The HTML-in-canvas origin trial; a trial token for arcward.app |
| W5 Cool before it stutters | [45](../design/45-cool-before-it-stutters.md) | 2 | 1 | A week of recorded data before the rule acts; four quality levels (#4603) |
| W6 The ring keeps time while you are away | [46](../design/46-the-ring-keeps-time.md) | 4 | 1, 2 | M3 on for migrations and storms; a Worker secret for sending |
| W7 Bring your own hardware | [47](../design/47-bring-your-own-hardware.md) | 4 | 1 | Someone with a MIDI keyboard or flight stick |
| W8 Keep your world | [48](../design/48-keep-your-world.md) | 3 | 1 | Nothing. Persistent storage itself is #4858 |
| W9 Field notes from a photo | [49](../design/49-field-notes-from-a-photo.md) | 3 | 1, 2 | An on-device model for the second half; sidekick session code (#4877) |
| W10 Reach more machines | [50](../design/50-reach-more-machines.md) | 2 | 1 | Nothing for the audit; a decision after it |
| G1 Ring of the day | [51](../design/51-ring-of-the-day.md) | 4 | 1, 3 | Identity (#4859) for the shared part |
| G2 Signal fires on the arch | [52](../design/52-signal-fires-on-the-arch.md) | 4 | 1, 3 | Identity (#4859) for the shared part |
| G3 First lap | [53](../design/53-first-lap.md) | 2 | 1 | Nothing |
| G4 The arch telescope | [54](../design/54-the-arch-telescope.md) | 3 | 2 | M3 on (#4853) for weather at the far place |
| G5 Repairs you can see from anywhere | [55](../design/55-repairs-you-can-see-from-anywhere.md) | 6 | 2, 3 | M4 for shared repairs |
| G6 Seed carrying | [56](../design/56-seed-carrying.md) | 4 | 2 | M3 on (#4853) |
| G7 Vista hunts | [57](../design/57-vista-hunts.md) | 3 | 1 | Nothing |
| G8 Follow the migration | [58](../design/58-follow-the-migration.md) | 3 | 2 | M3 on (#4853) |
| G9 Watch a year pass | [59](../design/59-watch-a-year-pass.md) | 2 | 2 | M3 on (#4853) |
| G10 The hull walk | [60](../design/60-the-hull-walk.md) | 4 | 4 | M6 |

## Added 2026-12-11: ring time

Building W6 showed that the game clock restarts on every load (#5052). Paul chose "Real time, always" (`docs/decisions/2026-12-11-ring-time-is-real-time.md`, design 61). Two group 1 tasks, `sim-ring-real-time` and `web-ring-real-time`, come before W6's notification tasks (#4906, #4907).

## Added 2026-12-12: the land through the year

Building G9 showed that nothing on the ground changes with the season (#5103). Paul chose "Plan it now" (`docs/decisions/2026-12-12-plan-the-land-through-the-year.md`, design 62). Nine tasks (issues #5204 to #5212), flag `season-look`, in group 2 (wave 28) except `render-water-ice` (wave 30). Order: `contract-season-look` and `content-leaf-habit` first; then `worldgen-season-look` and `render-season-look`; then `render-trees-seasons`, `render-groundcover-seasons` and `render-terrain-seasons` side by side; then `web-season-look`. They count toward the six-at-a-time limit like any idea task.

## Added 2026-12-20: W10 compatibility level and W5 governor

- Paul chose to build the compatibility level (`docs/decisions/2026-12-20-build-a-compatibility-level.md`). Five tasks in wave 28: `render-compat-flat-either` (#7356) and `render-compat-device-limits` (#7357) first, then `render-compat-depth-copy` (#7358), `render-compat-level` (#7359), `web-compat-level-offer` (#7360). Flag `compat-level`.
- Paul chose not to build the pressure governor (`docs/decisions/2026-12-20-no-pressure-governor.md`); #4903 is closed as not planned and pressure stays recorded.

## What Paul is asked

- Answered 2026-12-11: a few at a time, M3 first (`docs/decisions/2026-12-11-ideas-a-few-at-a-time.md`).
- Later, per idea: to try it behind its flag and say whether it goes on by default.
- HDR sky needs one look on an HDR screen before it can be on by default.
- Each design section ends with a short table of smaller choices and their defaults. They stand unless Paul changes them.

## How to see the board

`pnpm tasks` prints all tasks by wave; waves 27 to 30 are these. On GitHub, filter issues by the `ideas` label.
