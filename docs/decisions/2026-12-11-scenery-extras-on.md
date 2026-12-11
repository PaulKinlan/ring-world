# Antigravity's scenery extras go on; its extra HUD tools stay in the Flags panel

- Status: accepted
- Date: 2026-12-11
- Decided by: Paul (card, 16:59 UTC: "Scenery on, tools stay in panel")

## Context

Antigravity built about 120 features that Paul never chose: about 90 sky, weather, water
and wildlife effects (most are single render passes) and about 30 extra HUD tools. Decision
`2026-12-11-flags-on-as-much-as-possible` sent them to Paul as one card with three
options: scenery on and tools in the panel (recommended), everything on, or nothing yet.

## Decision

1. The scenery effects go on by default for High quality only (never phones, `?q=low` or a
   remembered lighter choice), after duplicates and broken ones are dropped.
2. The extra HUD tools stay off by default. Each is one click away in the Flags panel.

Not chosen: everything on (the default page already holds more than 200 controls);
leaving all of it off until Paul picks.

## What "after duplicates are dropped" came to

52 render-only passes are on (`SCENERY_DEFAULT_FLAGS` in `apps/web/src/skeleton/wire.ts`).
`?flags=no-scenery` switches all of them off; `?flags=no-<name>` one.

Left off, with the reason:

| Passes | Why |
| --- | --- |
| `canyon-swifts`, `kelp-forest`, `lagoon-manta`, `lagoon-turtles`, `meadow-butterflies`, `meadow-fireflies`, `ocean-albatross`, `ocean-dolphins`, `ocean-spouts`, `reef-jellyfish`, `reef-shoals`, `river-dragonflies`, `sky-flocks`, `thermal-eagles` | Earth animals. Decision `2026-12-08-life-native-to-the-ring`: each ring has its own unrelated tree of life. Wildlife comes from `fauna`, now on. |
| `habitat-lights`, `sea-traffic`, `cylinder-cityglow`, `wingtip-trails` | Settlements, ships and aircraft. Nothing decided says the ring is inhabited. |
| `ice-halo` (same as `halo-sundogs`), `noctilucent` (`noctilucent-clouds`), `galactic-rift` (`galactic-band`), `shore-glow` (`sea-phosphor`), `zodiacal-band` (`twilight-arch` and `gegenschein`), `circumzenithal-arc` and `subsun-glint` (`sun-pillars`), `valley-inversion` (`valley-mist`) | Two passes for one phenomenon; one of each is on. |
| `eclipse-corona`, `solar-corona`, `rim-meteors`, `canopy-spores`, `sun-shafts`, `cloud-lightning`, `snow-squalls`, `shadow-squares` | Something already on draws it: `sky-delighters` (corona, shooting stars), `micro-life` (pollen), `atmo-hifi` (light shafts), `weather-precip` (lightning, snow), the sky pass (shadow squares). |
| `wind-ribbons`, `hero-landmarks` | A wind visualisation, not scenery; landmarks now come from `models`. |
| `debug-grid`, `shader-debug-*` | Debug. |
| Scenery flags that also have page code (for example `rim-aurora`, `meteor-shower`, `arch-sunbeams`, `starwell-beams`, `space-tethers`) | They bring hotkeys or panels, so they count with the tools until looked at one by one. |

The duplicate choices were made from the passes' descriptions, not by eye: the cloud
machine this was done on cannot draw the game at a useful quality.

## Consequences

- Frame cost with all 52 on has not been measured on a real GPU. Each pass skips when its
  phenomenon is not in view, and the page starts no slower in software, but a busy sunset
  could stack several. The pull request carries `needs-gpu-check`; the two-daily
  performance audit should compare the default page with `?flags=no-scenery`.
- Laptops that start on High get them too. Four quality levels with automatic stepping
  down (#4603) is what will move them to the right tier.
- The Earth-animal and settlement passes need a choice from Paul before they can go on
  (they contradict or pre-empt lore decisions), or a rework that draws ring-native life.
