# Open Graph & Social Preview Cards (`Refs #4823`)

Reproducible `1200×630` JPEG social card pipeline producing `apps/web/public/og/*.jpg`
for bare `/` and `/r/*` / `/w/*` world links:

- `home.jpg`: composited from `assets/social/sources/og-hero-v1-dawn.jpg` (pass
  `--home-source assets/social/sources/og-hero-v2-twilight.jpg` to switch to the archived
  twilight plate in one command).
- `world-small.jpg`, `world-tuned.jpg`, `world-bishop.jpg`, `world-orbital.jpg`,
  `world-great.jpg`, `world-island-three.jpg`, `world-island-three-banded.jpg`,
  `world-topopolis.jpg`, `world-dusk.jpg`: captured directly from Arcward's real WebGPU
  engine via the pre-bundled bench server (`?benchShot=1`, Clean View `aw-clean`,
  `quality=high`, `fullSettle=1`) on hardware Metal 3, then composited with a frosted-glass
  lower-left badge, vector star-in-ring emblem, habitat title, and physical scale.

## Files

- `sources/og-hero-v1-dawn.jpg`, `sources/og-hero-v2-twilight.jpg`, `sources/README.md`:
  archived hero key-art plates and prompts (`AGENTS.md` Rule 5).
- `compose-og-card.ts`: card specifications, HTML/SVG vector overlay builder, JPEG SOF
  dimension parser, and Playwright `1200×630` JPEG compositor (targets `~80–130 kB`).
- `compose-og-card.test.ts`: pure Node unit tests (`node --experimental-strip-types --test assets/social/compose-og-card.test.ts`).
- `capture-world-cards.ts`: end-to-end capture + composite CLI for `home.jpg` and all 9
  real-engine WebGPU world cards.

## Regenerating

```bash
# Run pure Node compositor unit tests (no GPU / Chromium required):
node --experimental-strip-types --test assets/social/compose-og-card.test.ts

# Re-composite home.jpg only (requires Playwright Chromium, no WebGPU):
node --experimental-strip-types assets/social/compose-og-card.ts --home

# Capture & composite all 10 cards on real hardware WebGPU (Apple Metal 3 on macOS):
node --experimental-strip-types assets/social/capture-world-cards.ts

# Regenerate a subset of world cards:
node --experimental-strip-types assets/social/capture-world-cards.ts --only world-tuned,world-dusk
```
