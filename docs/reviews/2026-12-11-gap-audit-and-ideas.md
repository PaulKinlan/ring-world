# Gap audit and new ideas (2026-12-11)

- Asked for by Paul on 2026-12-11 (project thread "Audit gaps and brainstorm new ideas").
- Written by Claude Code (Fable 5.2). Nothing in it has been built; ideas are for Paul to choose from.
- Issues filed from it: #4852, #4853, #4854, #4855, #4856, #4857, #4858.


## Summary

Arcward's backlog is almost empty, but the game players get is well behind what the issue list says is finished. Only 14 issues are open and 1,964 are closed as completed. Yet 197 of the 253 feature flags are off, including every part of M3 "The Living Ring".

The three findings that matter most:

1. **Closed does not mean playable.** Wildlife, weather, seasons, caves, 3D models, transit, lore and survival all have closed issues and all sit behind flags. Nothing tracks you trying them or turning them on.
2. **The default page shows explorers who are not there.** The presence panel on arcward.app lists other explorers from a built-in demo feed. No live multiplayer server is deployed.
3. **The default page is busy.** The vision is "stand, walk, look up". A fresh visit loads more than 200 buttons and controls across its panels, which fits what the first playtester said.

Seven gaps had no issue and now have one (listed below). Twenty new ideas follow, ten that use newer Chrome features and ten for the world and the game. Sidekicks, performance and cost were left out because other work covers them.

## What a player gets today

A plain visit to arcward.app gives the M1 to M2 game plus a large set of panels. This was read from the live page in headless Chrome at 1440x900, without a GPU, so the controls were checked and the picture was not.

| Area | On the default page | Behind a flag, off |
| --- | --- | --- |
| Moving | Walk, fly, Suit, Flycycle, Ship, autopilot, chord drive | Brisker walking feel, drag-first controls, transit rides |
| Looking | Full M1.5 visual stack, photo mode, minimap, field guide | 92 extra sky, sea and weather effects, each its own render pass |
| Changing the world | Dig, Draw, Build | Cairns, echo stones, physical artifacts |
| Living world | Pollen and fireflies | Wildlife, weather, rain and snow, seasons, caves, plants on the arch |
| Other people | Presence panel (demo data), shared edits | Avatars, shared-worlds directory |
| Later milestones | None | Lore decoder, survival, gear, system space, gates |
| Options | Quality High or Low, UI scale, reduced motion, contrast, audio, controls | Four quality levels, accessibility panel |

The flag table in README counts 253 flags, 56 on. Of the 197 that are off, 92 are single render passes, 58 are page features and 46 are both.

The page holds more than 200 distinct buttons and controls once its panels are counted. The first playtester's notes on 2026-12-11 were mostly about finding their way through them.

## Gaps: decided, but not what players get

These are things with a decision or closed issues behind them that a visitor does not get today.

| Gap | What was decided or wanted | What is true now | Issue |
| --- | --- | --- | --- |
| The Living Ring (M3) | M3 comes next; finished features belong in core with simple options | Wildlife, weather, seasons, caves and arch plants are built, flag-only, with all their issues closed. No try-it links, no exit gate | [#4853](https://github.com/PaulKinlan/ring-world/issues/4853) (new) |
| Explorers who are not there | Real presence arrives with shared worlds (M4) | The presence panel shows "3 explorers at hi-bas" from a demo feed. The deployed worker has no Durable Objects | [#4852](https://github.com/PaulKinlan/ring-world/issues/4852) (new) |
| Four quality levels | Low, Medium, High, Ultra with automatic stepping down (2026-12-10) | Options offers High and Low. The flag is off | [#4603](https://github.com/PaulKinlan/ring-world/issues/4603) (open) |
| Craft models | Lancer flycycle and Swept Delta ship chosen (2026-12-09) | Craft launch from the default page while the models flag is off. Not checked by eye | [#4854](https://github.com/PaulKinlan/ring-world/issues/4854) (new) |
| Names from other works | Arcward's worlds and creatures are its own | Presets are named Rama, Island Three and Heaven's River, and two show in World Lab | [#4855](https://github.com/PaulKinlan/ring-world/issues/4855) (new) |
| The first 30 seconds | Arrive on the ground at a chosen view and time; box-art view "first light" | The `first-light` arrival and landing in front of a sector's best feature are both off | Covered by #4853's pattern; no separate issue |
| The glider | Chosen as the signature way to travel (MV2) | Glider code exists in the sim. No Glider control was found on the default page | Needs a play check |
| UI drawn into the canvas | UI in HTML, drawn with HTML-in-canvas where supported | Used in one place, survey callouts, which is off | See idea W4 |
| Shared worlds design | One Durable Object per 2 km region, op logs, accounts | Shared edits go through plain HTTP routes into a D1 database. This is M4 work and is expected to be unfinished | None needed yet |

Twenty-five task files in `docs/tasks/` have no matching issue title, for example `ui-weather-hud`, `ui-caves-hud`, `audio-survival` and `sim-suborbital-chord-drive`. Most were built anyway, so this is housekeeping.

## Gaps: wanted, with nothing tracking them

These had no issue before this audit. Each now has one.

| Gap | Where it was asked for | Issue |
| --- | --- | --- |
| Launch chores: trademark search for Arcward, the rude sector-name filter, freezing the generator version, security headers, a way to report things in shared worlds, privacy and terms pages | Decisions D9, `rude-sector-names-before-release`, `generator-version-dev`; design 22 and 38 | [#4856](https://github.com/PaulKinlan/ring-world/issues/4856) |
| Key rebinding, a field of view setting, a colour-blind check | Design 30: "every binding can be changed, on every device" | [#4857](https://github.com/PaulKinlan/ring-world/issues/4857) |
| Local saves can be cleared by the browser; nothing asks for persistent storage and there is no whole-save export | Design 22: single-player saves live in the browser's private storage | [#4858](https://github.com/PaulKinlan/ring-world/issues/4858) |

Two larger wants from the original goal are still only flag-level sketches and belong to M6: a universe of many rings, and travel between them. They need no issue until M6 is planned.

## Decisions still waiting

Nineteen decision records are still marked proposed, and one question file is open.

| Group | Records | Suggested handling |
| --- | --- | --- |
| Cylinder worlds | `cylinder-light-sources`, `spin-gravity-exact-rotating-frame`, `topopolis-class-on-oneill-cylinders` | One card each; they change what cylinder worlds are |
| Living world and climate | `living-world-approach`, `climate-model` | Accept; later accepted decisions already build on them |
| Budgets and phones | `hero-gpu-budget`, `mobile-quality-governor-details` | Leave to the performance work |
| Engine details | `sim-render-split`, `rng-algorithms`, `detmath-wasm-toolchain`, `deploy-build-mechanics`, `province-ids-and-water-lattice`, `render-hifi-contract-choices`, `render-pass-conventions`, `temporal-resolve-choices`, `tree-mesh-conventions`, `water-carve-choices`, `waterfalls-pass-order`, `sim-water-tuning` | Accept in one go; each records a choice that is already built |
| Open question | `ci-concurrency-and-overnight-decisions` | Overtaken by switching CI off; close it |

About twenty smaller design choices in sections 16 to 31 were never put to you, such as climbing (MV3), private names for discoveries (CL2) and music (A1). Your standing rule makes them default to the documented recommendation. Issue #4856 includes writing those down as decisions.

A card on the sky-riders feature and the other unchosen Antigravity features is also still owed from earlier.

## Ideas: Chrome and the web platform

The strongest of these is an HDR sky, because it serves the first goal (grandeur) with a shipped feature and a small change. None of the ten is in the Chrome capabilities roadmap (design 38) or the sidekicks draft. Statuses were looked up on 2026-12-11 and should be confirmed on Chrome Platform Status before building.

| # | Idea | What the player gets | Platform piece and status | Size |
| --- | --- | --- | --- | --- |
| W1 | HDR sky | On an HDR screen the star is truly bright, the arch glows, and an eclipse's diamond ring dazzles. Standard screens are unchanged | WebGPU canvas `toneMapping: "extended"` with a wide-gamut colour space. In Chrome since about version 129 ([intent to ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/rBQIRHUEAe8)). Not used in the code today | Small |
| W2 | Magic window | On a phone, hold it up and turn around to look at the arch, as if the phone were a window onto the ring. Ideal for shared links | Device orientation events. Long shipped | Small |
| W3 | Stand on the ring in VR | Put on a headset and stand under the arch at true scale | The WebXR and WebGPU binding is an editor's draft (June 2026) and still behind flags in Chrome ([spec](https://immersive-web.github.io/WebXR-WebGPU-Binding/)). A spike now, a feature when it ships | Spike |
| W4 | Screens in the world | Transit boards, craft cockpits and a hand-held atlas that are real HTML drawn into the 3D scene, readable by screen readers | HTML-in-canvas. Origin trial runs through Chrome 154, with breaking changes in 150 and 155 ([update](https://developer.chrome.com/blog/html-in-canvas-ot-changes)). Your standing wish; used once today, off | Medium |
| W5 | Cool before it stutters | Graphics step down when the laptop starts to heat, before frames drop | Compute Pressure API, shipped on desktop Chrome. Feeds the existing quality governor | Small |
| W6 | The ring keeps time while you are away | "Eclipse over your camp in ten minutes." "The migration reaches your valley today." Possible because weather, seasons and eclipses are functions of time | Installed app, Web Push, app badge | Medium |
| W7 | Bring your own hardware | Play echo stones and wind chimes from a MIDI keyboard; fly with a flight stick | Web MIDI and WebHID, both shipped in Chrome | Small each |
| W8 | Keep your world | Saves that the browser will not clear, and one file you can export, back up or hand to a friend | Persistent storage and the File System Access API. The first half is [#4858](https://github.com/PaulKinlan/ring-world/issues/4858) | Small |
| W9 | Field notes from a photo | Take an in-game photo and get a short naturalist's note about what is in view, grounded in the survey facts, written on the device | Prompt API with image input ([docs](https://developer.chrome.com/docs/ai/prompt-api)). Extends #4801 | Medium |
| W10 | Reach more machines | The game runs on older Android phones and on Linux setups where full WebGPU fails, as the playtester's did | WebGPU compatibility mode ([intent to ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/N3RlLGCOTJ4)). Needs a renderer audit first | Spike |

## Ideas: the world and the game

The strongest of these is a ring of the day, because generation is free, every ring already has one public world, and it gives people a reason to come back together. All ten lean on things only a ringworld has: the whole world is visible overhead, and everything is a function of seed, place and time.

| # | Idea | What it is | Builds on | Milestone fit |
| --- | --- | --- | --- | --- |
| G1 | Ring of the day | Everyone gets the same new ring each day. Its shared atlas fills in over 24 hours, then it is kept as a gallery of postcards and links | Deterministic rings, one public world per ring, postcards | M4, or a single-player version now |
| G2 | Signal fires on the arch | Light a fire and it shows as a point of light on the arch for everyone on the ring. Chains of fires become a shared ritual | Sky arch beacons, cairns. Replaces the demo presence feed with something real | M4 |
| G3 | First lap | On a small ring or cylinder, walk all the way round and arrive back at your own cairn, which you watch coming down the arch towards you | Small first ring, cairns, journal odometer | Now |
| G4 | The arch telescope | Zoom into any point on the arch, see its terrain, weather and daylight, pin it and travel there. The sky becomes the map in practice | Overview data, arch lens, quick jump, atlas | M3 |
| G5 | Repairs you can see from anywhere | Fix a dead light segment or a stalled shadow plate and the change shows in the sky for the whole ring, for good. Big repairs need many players | Failing first ring (D8), transit repair (S4), shared edits | M4 to M5 |
| G6 | Seed carrying | Gather seeds in one province and plant them in another. Groves grow by the ecology rules and show as colour on the arch | Tree of life, ecology grid, shared edits | M3 to M4 |
| G7 | Vista hunts | A daily generated assignment: find the place where an eclipse lines up with a waterfall, or two sister rings rise over a lake | Notable features, the spectacle almanac, photo mode | Now |
| G8 | Follow the migration | Travel with a herd or flock across provinces for a season, as a journey with a beginning and an end | Seasons and migrations decision, fauna | M3 |
| G9 | Watch a year pass | Sit on a ridge and scrub time through seasons, not only through a day | Ecology and weather as functions of time, photo timelapse | M3 |
| G10 | The hull walk | Go through the foundation to the outside of the ring and walk under the stars, with spin trying to throw you off | Digging to the foundation, system space | M6 |

G3 and G7 use only features that are already built, so they are the cheapest way to give a new player a goal.

## Recommended next steps

1. Stop showing demo explorers as real ones (#4852). It is small and it is the only gap that misleads players.
2. Treat M3 as not finished until you have tried each part and it is on by default (#4853). This is the real backlog.
3. Pick one web idea and one world idea to design next. The recommendations are W1 (HDR sky) and G1 (ring of the day), with G3 (first lap) as a cheap goal for new players.
4. Accept the twelve engine-detail decision records in one go, and take the three cylinder records as cards.

Nothing here has been built. Each chosen idea gets a design section and task files before any code.

## How this was checked

- Read `docs/design` (the vision, the roadmap sections and every section's open choices), `docs/plan`, `docs/questions`, `docs/reviews` and the titles and status of all 135 decision records, at commit b88b838 on `main`.
- Listed every GitHub issue: 14 open, 1,978 closed (1,964 completed, 14 not planned), and the two open pull requests.
- Read the generated flag table in README and the default-flag list in `apps/web/src/skeleton/wire.ts`.
- Loaded arcward.app in headless Chromium at 1440x900 and listed its controls and the Options panel. There was no GPU, so nothing visual was judged.
- Searched the code for each wanted feature. "Not found" means a search of `apps` and `packages` found nothing; it is marked where a play check is still needed.
- Left out on purpose: sidekicks (design 39 draft), performance and cost audits, and CI.

## Sources

- [WebGPU extended range (HDR) intent to ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/rBQIRHUEAe8)
- [WebXR/WebGPU Binding Module, editor's draft](https://immersive-web.github.io/WebXR-WebGPU-Binding/)
- [HTML-in-canvas origin trial changes](https://developer.chrome.com/blog/html-in-canvas-ot-changes)
- [The Prompt API](https://developer.chrome.com/docs/ai/prompt-api)
- [WebGPU compatibility mode intent to ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/N3RlLGCOTJ4)

These pages were found by search and their summaries read; the pages themselves were not opened in full.
