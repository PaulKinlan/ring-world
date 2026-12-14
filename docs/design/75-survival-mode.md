# 75. Survival mode: what it feels like, and how it fits the ring

Status: **accepted by Paul, 2026-12-13** (card, 23:35 UTC). Choices SM1 to SM5 are decided
(`docs/decisions/2026-12-13-survival-mode-design.md`, Paul, all five recommended options).
Build tasks are issues #5958 to #5967. Written by Claude Code (Opus 5.5) in the
project thread "Design survival mode and its tone". It turns the outline in 27 into a
design, and records what is already built behind `?flags=survival` and what has to change.

Already decided, and not reopened here:

- Explore stays the default and stays calm. Survival is an opt-in: per save on `/r/`,
  per player on `/w/` (`2026-12-09-survival-opt-in-with-lore`).
- Tone and condition are generated per ring; the first ring is old, failing and mostly
  empty (`2026-12-07-tone-varies-per-ring`).
- First person only (MV1). A fresh start puts you straight on the ground (O1).
- Life is native to each ring (`2026-12-08-life-native-to-the-ring`).
- Ring time is real time (`2026-12-11-ring-time-is-real-time`). Days run from 4 hours to
  2 days of real time, and up to 8 days on a great ring.
- Combat is out of scope (00).

## 1. The idea in one paragraph

Survival is the same exploring, on a ring that can hurt you. You still see something far
away and go there. What changes is that the trip is something you plan and remember: you
fill your flask at the last river before the dry country, you make camp before the plate
slides over the star, you go back for the pack you dropped when you misjudged a cliff.
The ring's own condition sets how hard that is. A pristine ring still looks after you;
a wrecked one is trying to kill you. **The player picks whether to survive; the ring
decides how hard it is.**

## 2. Pillars

1. **Pressure on the trip, never chores at home.** A need should change which way you
   walk, not make you stop to press a button. If a need never changes a route choice, it
   is not worth having; if it interrupts more than about once every 20 minutes of play,
   it is too much.
2. **Every danger is readable in advance.** You can see the dry country, the cold
   coming, the thin air at altitude. Nothing kills you without warning except a fall you
   chose to risk. A survival death should feel like your mistake, never the game's.
3. **Mistakes cost time and things, not the save** (S1 middle; SM1, SM2).
4. **The ring is the difficulty setting.** Condition (pristine, weathered, failing,
   wrecked), class and climate decide what you face. Two rings should feel different to
   survive on, not just look different.
5. **Explore pays for nothing.** Survival adds no cost to Explore mode: zero frame time,
   zero bundle, zero DOM with the mode off (this is already true of the built code).

## 3. How time works (SM4)

Ring time is real, and a ring night can last hours or days of real time. So survival
cannot work on the ring's clock the way most survival games do.

- **Your body runs on play time.** Needs only change while you are in the world and the
  tab is visible. Close the tab and nothing drains. (The built sim already steps needs by
  frame time, not ring time; keep it that way.)
- **A camp is where you stop.** Leaving at a camp is safe and is what the game suggests
  when you open the menu at night ("Make camp and come back at dawn: about 3 h 20 min").
  Leaving in the open is allowed and costs nothing either; the camp is a convenience,
  not a trap.
- **Nights are not skipped.** The world stays at real time for everyone, so a night is a
  hazard window you either play through, with fire, light and warm gear, or step away
  from at a camp. Night matters through warmth and light, not through a sleep meter.
- **No rest or sleep need** (S2: no).

This keeps the real-time rule whole: the sky, signal fires, migrations and ring of the
day stay the same for everyone, including survival players.

## 4. Needs (SM3)

Four needs and health. Pacing is in **play time**, at the Expedition setting on a
temperate province:

| Need | Drains from | Lasts about | Refilled by | Ring twist |
| --- | --- | --- | --- | --- |
| Water | Time, heat, running, swimming in salt | 25 min | Rivers, lakes, rain, builders' conduits, a filter canteen for anything doubtful | Dry provinces (climate fields, 23) are where water planning bites |
| Food | Time | 75 min | Native plants and animal products the survey marks as edible; trail rations made at camp | Edibility comes from the ring's tree of life (12), so learning what to eat is per ring |
| Warmth | Night, altitude, wet, wind, stalled plates | Only drains when cold | Fire, shelter, warm gear, sunlight | Shadow-square nights fall suddenly; a stalled plate is a strip of permanent night (02) |
| Air | Altitude, breaches, airless sectors | Only drains when thin | Coming down, suit gear | Plateaus and rim walls are thin; breaches suck air out (23) |
| Health | Falls, a need at zero, hazards | | Slowly, while every need is above a third; faster at camp | |

The built tuning (`packages/sim/src/survival/tuning.ts`) sets one meal and three or four
drinks per 86,400 s of play, which is a day of play: no one would ever feel it. It must
move to the numbers above. All numbers are data, so presets and per-ring profiles only
change multipliers.

**When a need is empty** you do not die at once: health falls slowly (about 5 minutes
from full to down), the screen and sound tell you plainly, and the nearest known fix is
marked if you have surveyed one.

### Showing needs

No permanent meters by default (SM3). The body tells you:

- **Cues, in order:** a sound and a small text line ("Thirsty") when a need crosses a
  half; a stronger cue at a quarter (frost at the screen edge for cold, heavier breath for
  thin air, a dry-mouth sound for thirst); a clear warning at a tenth.
- **Every cue has a non-visual and a non-audio form** (30): text line and caption for
  each, no colour-only signal, frost and vignette obey reduced motion and can be turned
  off.
- **"Check yourself"** (a key and a menu item) opens the full readout: the four needs,
  health, ambient temperature, air, and what you are carrying. The built survival panel
  becomes this view rather than an always-on HUD.
- A setting shows the meters all the time, for players who prefer them.

## 5. The ring sets the difficulty (SM1)

One survival setting, **Expedition**, tuned by the ring. Each ring gets a survival profile,
generated from its spec like everything else (worldgen, no hand placement):

| Condition | What it is like | Typical dangers | What is plentiful |
| --- | --- | --- | --- |
| Pristine | The ring still works. Mild nights, water everywhere | Falls, altitude, getting lost | Food and water; little salvage |
| Weathered | Small failures. Some dry provinces, colder nights | Dry country, cold, weather | A mix |
| Failing (the first ring) | Machinery breaking. Stalled plates, broken conduits, breach winds | Cold strips, thin air near breaches, failing machinery | Salvage |
| Wrecked | Airless sectors, dead light, vacuum | Air, cold, long dark | Salvage, little life |

Class and climate add on top: a great ring's long days make each night rare but long; a
small ring's short days bring nights often; a dry ring (low rainfall, 23) makes water the
main story. The profile also gives each sector a **danger rating** the survey shows, so
pillar 2 holds at a distance.

Presets (Gentle, Harsh) are left out of the first version. Because all tuning is
multipliers, adding them later is a data change if playtests ask (SM1 option c).

## 6. Death (SM2)

- When health reaches zero you black out and **wake at your last camp** (or at your
  arrival point if you have none), with needs at about two thirds.
- **What you carried stays where you fell**, as a pack with a marker on your map and
  compass. Walk back and pick it up. It stays until you fetch it; a new death replaces
  the old pack, so there is only ever one.
- Gear you are wearing (cloak, canteen, suit) stays on you. Survey, atlas, journal and
  unlocks are never lost.
- Each death is logged with the cause and the world address (obs gameplay event, 32).
- In a shared world, other players cannot take your pack (22, moderation).

The built code respawns you in place with everything kept; that changes to the above.

## 7. Danger from creatures (SM5)

First version: **the land, the weather and the ring's machinery are the danger; creatures
are not.** Creatures can still matter: herds lead to water (follow the migration, 58),
some are food sources, some foul water. Territorial or hunting creatures need animation,
AI and readable warnings that do not exist yet, and they are the first thing to add once
the needs loop is proven (SM5 options b and c).

## 8. What you do: the loop and the ladder

### A session (30 to 60 minutes)

1. From camp, pick something far away. The survey shows its distance and the danger
   rating of the sectors on the way.
2. Check yourself: water, food, light. Fill up, make a ration if needed.
3. Go. On the way, the survey marks water, edible life and shelter you pass.
4. Something turns: the dry country is wider than you thought, a plate is coming over,
   a storm. You change route, find water, or make camp.
5. You reach it, or you make camp short of it and carry on next time.

### The ladder

Progress mostly unlocks reach, as in Explore (20). Gear is found or made, never bought.

| Step | What you gain | What it opens |
| --- | --- | --- |
| 1. Arrival | A flask, two rations, the survey tool | The local province |
| 2. First camp | Fire and a lean-to from local material; a camp is a wake point and a store | Nights, longer trips |
| 3. Reading the land | Survey upgrade that marks edible life and drinkable water; filter canteen | Dry country, strange provinces |
| 4. Builders' salvage | First ruin; working salvage; warm cloak; builder-style parts (10) | Cold strips, altitude |
| 5. The network | Repair a transit station with salvage (S4: most need repair) | Travel between places you have reached |
| 6. The edges | Suit gear for thin air and breaches | Rim walls, wrecked sectors, and later rim ports (29) |

The glider is still found early (21, MV2).

### How it uses what already exists

- **Climate (23):** dryness and temperature drive water and warmth directly.
- **Ring faults (55):** stalled plates and breaches are survival hazards for free.
- **Digging and building (10):** dug ground becomes material; building always costs
  materials in survival; the built shelter enclosure warmth (#3334) stays.
- **Signal fires (52):** a fire you light warms you, and is seen from across the arch.
- **Seed carrying (56):** plant a food grove near a camp you come back to.
- **Follow the migration (58):** herds lead to water in dry seasons.
- **Season look (62):** winter nights are colder; the land shows it.
- **Sidekicks (39):** a sidekick can warn and point, never eat, drink or carry for you.
- **First lap (53):** a survival lap, all the way round on foot, is the long challenge.

## 9. Shared worlds

As S5 recommends, and as already decided: needs and hazards are per player. Building costs
materials for everyone in the shared world, so an Explore player cannot out-build a
survival player. A survival player's pack, camp and wake point are theirs only.

## 10. Starting survival

- **Fresh start:** the first arrival stays the same calm moment. Survival is offered in
  the new-ring menu and in settings, never on the first screen (31). Choosing it starts a
  new survival save for that ring; the Explore save is kept.
- **Shared world:** a per-player switch in settings, which takes effect at your next camp
  or arrival.
- The first time survival starts, three short hints, each shown once: check yourself,
  make camp, the danger rating.

## 11. What is built today, and what changes

Survival code was built in waves 18 to 26 from task files alone, before this design.
It is behind `?flags=survival` and off by default.

| Built | Where | Keep, change or remove |
| --- | --- | --- |
| Needs model: hydration, nutrition, warmth, air, health; exposure from light, altitude, water, wind, stalled plates, falls | `packages/sim/src/survival/` | **Keep.** Retune to play-time pacing (section 4); add the ring profile input |
| Always-on vitals HUD with alert levels | `packages/ui/src/panels/survival/` | **Change** into the "Check yourself" view; add the cue layer |
| Respawn in place, keep everything | `apps/web/src/survival/boot.ts` | **Change** to wake at camp, pack left where you fell |
| Pack: 16 slots, 36 kg, items and recipes | `packages/sim/src/inventory/` | **Keep** the pack. Move item and recipe definitions into content files (27: one file each) |
| Hard-coded food ("Arch Fruit", "Tidal Kelp") | `packages/sim/src/inventory/catalog.ts` | **Change** to edible life from the ring's tree of life |
| Five progression milestones, camps, relay repair | `apps/web/src/survival/progression.ts` | **Change** to the ladder in section 8; much of the logic moves out of `apps/web` into `sim` |
| Survival audio: breath, heartbeat, shelter warmth | `packages/audio/src/survival/` | **Keep**, driven by the cue layer |

## 12. How we will know it works

Telemetry (32, gameplay events only): deaths per hour by cause and address, time to first
camp, how often each need reaches a quarter, whether players quit at a death.

Playtest goals, at Expedition on the first ring:

- A new survival player makes a first camp within 20 minutes.
- In an hour, needs change the route at least twice, and cause at most one death.
- No death without a warning at least a minute before, except falls.
- Explore mode frame time and bundle unchanged with the mode off.

## 13. Work

Ten task files in `docs/tasks/` (waves 47 to 50), one issue each (#5958 to #5967). Telemetry events (section 12) are part of each sim task.

| Task | Package | Wave | Size | What |
| --- | --- | --- | --- | --- |
| `worldgen-survival-profile` (#5958) | `packages/worldgen` | 47 | M | Per-ring survival profile and per-sector danger rating from condition, class, climate |
| `worldgen-edible-life` (#5959) | `packages/worldgen` | 47 | M | Edibility and water safety from the tree of life |
| `content-survival-items` (#5960) | `packages/content` | 47 | S | Items and recipes as content files with a schema |
| `sim-survival-pacing` (#5961) | `packages/sim` | 48 | S | Play-time pacing, empty-need health fall, profile input, cue thresholds |
| `sim-survival-camps` (#5962) | `packages/sim` | 48 | M | Camps as wake points and stores; safe stop; time to dawn |
| `ui-survival-cues` (#5963) | `packages/ui` | 48 | M | Cue layer, black-out screen and the "Check yourself" view |
| `render-survival-cues` (#5964) | `packages/render` | 48 | S | Frost and vignette, within budget, reduced-motion aware |
| `sim-survival-death` (#5965) | `packages/sim` | 49 | M | Black out, wake at camp, one dropped pack with marker |
| `sim-survival-ladder` (#5966) | `packages/sim` | 49 | M | The six-step ladder, native food, crafting from content, station repair |
| `web-survival-start` (#5967) | `apps/web` | 50 | M | New survival save, per-player switch in `/w/`, hints, wiring, playtest log |

Creatures as danger (SM5 b or c) and presets (SM1 c) are later, separate work.

## Choices (decided 2026-12-13)

Paul chose the recommended option of each (decision `2026-12-13-survival-mode-design`).

- **SM1. Difficulty and tone.** (a) **One Expedition setting, made harder or easier by the
  ring's condition.** *Recommended.* (b) Cosy everywhere. (c) Expedition plus Gentle and
  Harsh presets. (d) Harsh: survival is the game.
- **SM2. Death.** (a) **Wake at your last camp; your pack stays where you fell.**
  *Recommended.* (b) Wake at camp, keep everything. (c) As (a), plus an optional one-life
  setting.
- **SM3. Needs and how they show.** (a) **Water, food, warmth, and air where thin; cues
  instead of meters.** *Recommended.* (b) The same needs as always-on meters. (c) Water and
  warmth only for now.
- **SM4. Time away and long nights.** (a) **Needs run on play time; a camp is the safe
  place to stop; nights are not skipped.** *Recommended.* (b) Survival saves keep their own
  faster clock so sleeping skips the night. (c) Needs drain while away, but you cannot die
  offline.
- **SM5. Creatures.** (a) **Not a danger in the first version.** *Recommended.* (b)
  Territorial creatures that warn, then knock you down. (c) Predators that hunt, which you
  scare off or escape.

S2 (no sleep need), S4 (most stations need repair) and S5 (per-player needs, building
always costs materials) follow 27's recommendations, as Paul said unanswered choices do.
