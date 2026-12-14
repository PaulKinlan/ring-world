# 27. Survival systems

Status: **outline for later.** Survival comes after the walk (00). This section fixes
the shape so earlier systems leave room for it. Choices S1 to S4 are open.
The full survival design, which answers S1 to S3 through choices SM1 to SM5, is in
[75-survival-mode.md](75-survival-mode.md) (draft, 2026-12-13).

## Principle

Survival adds **pressure to the exploration loop** (20); it does not replace it. You
still see something far away and go there. Survival makes the trip something to plan:
water, shelter before a long night, gear for thin air, a route round a breach.

## Needs

| Need | Pressure from | Ring-specific twist |
| --- | --- | --- |
| Water | Time, heat, exertion | Deserts on rings with low ocean fraction; drinking from builders' conduits |
| Food | Time | Native life only (decision `2026-12-08-life-native-to-the-ring`); edibility data comes from 12 |
| Warmth | Night, altitude, weather | Shadow-square nights are sudden; a stalled plate is permanent night (02) |
| Air | Altitude, breaches | Thin air on plateaus and near rim walls; decompression near a breach (23) |
| Rest | Optional, see S2 | |

No stat ticks down so fast that exploring becomes chores. Proposal: one meal and a few
drinks per in-game day on a normal ring.

## Hazards

Weather (23), cold and heat, thin air, falls (21, MV4), dangerous creatures (12), water,
breaches, and failing builders' machinery. Combat stays out of scope (00): dangerous
creatures are avoided, scared off, or survived, until a decision says otherwise.

## Inventory

- Slot and weight limit, small enough that choices matter on a long trip.
- Items are entities with components (05). Item types are content data, one file each.
- Containers at shelters and in structures (10).

## Materials and crafting

- **Dug ground becomes material** (10 left this open; recommended yes). Each volume
  material (soil, sand, clay, rock types) yields a resource. The foundation yields nothing.
- **Life yields material** by species data (12): wood, fibre, food.
- **Builders' salvage** from ruins and the builders' layer (10): rare, and the source
  of the best gear, which ties progression to exploration and lore (28).
- **Crafting** at your hands for simple things, at workstations for the rest.
  Recipes are content data.

## Building progression

Part sets (10) unlock by material and by salvage: rough shelter from local materials
first; builder-style parts once you can work salvage. Shelters matter: a place to wait
out a long night, store things, and respawn.

## Travel in survival

Travel by address is limited to places you have reached (20). Transit stations may need
repair before use (13 asks this; S4).

## Death

See S3. Whatever is chosen, a death is recorded with the world address in `obs` (as a
gameplay event, not personal data, 32), which helps tuning.

## Survival is a world setting

In single player, explore or survival is chosen per save. A ring's shared world (22)
is one world for everyone, so the mode cannot be a world setting there: see S5.
Difficulty presets tune the same systems.

## Open choices

**S1. Tone of survival.**
- (a) Cosy: needs are gentle, death is cheap.
- (b) **Middle: a long trip needs planning; mistakes cost time and items, not the save.**
  *Recommended:* keeps the focus on exploring.
- (c) Harsh: survival is the game.

**S2. Sleep and rest as a need?** Recommended: no need, but sleeping skips a long night
in single player.

**S3. Death.** (a) **Respawn at your last shelter, drop your carried items where you
died.** *Recommended.* (b) Lose nothing. (c) Optional permadeath setting as well.

**S4. Transit stations in survival.** (a) Always work. (b) **Most need repair with
salvage before first use.** *Recommended:* turns the network into the long-term goal.

**S5. Modes in a ring's shared world.** Every ring has one shared world (22).
Recommended: needs and hazards are chosen per player, while building in the shared
world always costs materials, so explore-mode players cannot out-build everyone else.
