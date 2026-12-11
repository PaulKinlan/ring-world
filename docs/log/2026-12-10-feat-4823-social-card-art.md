# 2026-12-10 — Bespoke `/` Homepage Key Art & Real-Engine WebGPU World OG Cards (Refs #4823)

**Tool / Model:** `[antigravity auto]` (`@light`)
**Branch:** `antigravity/feat-4823-social-card-art`
**Closes:** `#4823` (Social Sharing Images, Root OG Meta & PNG App Icons — Slice 2, companion to merged Slice 1 `PR #4824`)

## What changed

Fast-forwarded cleanly onto `origin/main` (`7d5d5f064`, including merged `PR #4824`) and added the `Open Graph & Social Preview Cards` section to `assets/social/README.md`:

1. **Archived key-art sources & prompts (`assets/social/sources/`, `AGENTS.md` Rule 5):**
   - `assets/social/sources/og-hero-v1-dawn.jpg` (`1344×756`, active `/` hero plate — golden coastal dawn, turquoise bay, crimson/emerald foliage, spinning ring arch, shadowed lower-left stone cliff).
   - `assets/social/sources/og-hero-v2-twilight.jpg` (`1344×756`, archived twilight alternate — swappable in 1 CLI flag `--home-source`).
   - `assets/social/sources/README.md`: exact resolution, role, and prompt provenance for both plates.
2. **Reproducible `1200×630` vector compositor & real-engine WebGPU capture pipeline (`assets/social/`):**
   - `assets/social/compose-og-card.ts`: defines all 10 card specs (`HOME_CARD_SPEC` + 9 `WORLD_CARD_SPECS`, 100% `#8544` IP-hygiene clean), renders crisp vector star-in-ring SVG emblem (matching `apps/web/public/icon.svg`), multi-stop lower-left scrim, frosted-glass habitat badges (`backdrop-filter: blur(18px)`), tabular physical-scale typography, HTML escaping, JPEG SOF0/SOF1/SOF2 dimension parser, and adaptive quality JPEG output (`q ∈ [82, 90]`, target `<= 145 kB`).
   - `assets/social/compose-og-card.test.ts`: pure Node unit tests (`node --experimental-strip-types --test`) verifying all 10 card definitions, zero `#8544` IP hits, HTML/XSS escaping, vector SVG embedding, and JPEG dimension parsing.
   - `assets/social/capture-world-cards.ts`: boots Arcward's pre-bundled visual bench server (`startVisualServer`), captures all 9 Ring Class & Habitat vistas on real hardware WebGPU (`apple · metal-3`, Clean View `?benchShot=1`, `quality=high`, `fullSettle=1`, `1.5×` DPR supersampled down to `1200×630`), enforces zero errors and hidden `#boot-message` (zero warning banners), and composites all 10 JPEGs into `apps/web/public/og/`.
   - `assets/social/OG-CARDS.md`: regeneration guide.
3. **Committed `1200×630` JPEG cards (`apps/web/public/og/*.jpg`, `832 kB` total, all `q=90`):**

| File | Resolution | Size | Capture Source (`apple · metal-3`, `0` errors) |
| --- | --- | --- | --- |
| `home.jpg` | `1200×630` | `126.6 kB` | Bespoke hero plate `og-hero-v1-dawn.jpg` + vector wordmark & star-in-ring emblem |
| `world-small.jpg` | `1200×630` | `81.6 kB` | `/r/amber-hollow?class=small&t=0.31&alt=240&look=0,14` |
| `world-tuned.jpg` | `1200×630` | `85.3 kB` | `/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.285&alt=180&look=6,11` |
| `world-bishop.jpg` | `1200×630` | `75.1 kB` | `/r/bishop-vista?class=bishop&t=0.38&alt=620&look=0,18` |
| `world-orbital.jpg` | `1200×630` | `101.1 kB` | `/r/amber-hollow?class=orbital&t=0.725&alt=220&look=8,10` |
| `world-great.jpg` | `1200×630` | `86.4 kB` | `/r/amber-hollow/basne-gen/158.72,457.728?class=great&t=0.38&alt=650&look=8,9` |
| `world-island-three.jpg` | `1200×630` | `53.6 kB` | `/r/amber-hollow?cylinder=island-three&t=0.44&alt=420&look=90,14` (`oneill-cylinder`) |
| `world-island-three-banded.jpg` | `1200×630` | `89.4 kB` | `/r/amber-hollow?cylinder=island-three-banded&t=0.46` (`oneill-cylinder`) |
| `world-topopolis.jpg` | `1200×630` | `62.1 kB` | `/r/amber-hollow?cylinder=topopolis&t=0.42&alt=1800&look=90,10` (`oneill-cylinder`) |
| `world-dusk.jpg` | `1200×630` | `50.8 kB` | `/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.762&alt=160&look=180,18` |

4. **Asset regression test (`apps/web/dev/og-assets.test.ts`):** verifies all 10 `apps/web/public/og/*.jpg` files exist, carry valid JPEG SOI/EOI + exact `1200×630` SOF dimensions, and stay within `20–250 kB`.

## Visual inspection & refinements

Every single card (`10/10`) was visually inspected after capture:
- Caught and removed a `#boot-message` sector-fallback toast on initial `world-small` & `world-orbital` captures by switching to ring-root addresses (and added an automated hidden `#boot-message` assertion in `capture-world-cards.ts`).
- Shifted `world-orbital` to golden-amber sunset (`t=0.725`) for distinct orange-star atmosphere over shimmering ocean, and raised `world-bishop` altitude to `alt=620` to clear a foreground canopy branch and reveal the forest/bay horizon beneath the broad Bishop Ring arch.

## Verification

- `node --experimental-strip-types --test assets/social/compose-og-card.test.ts`: `3/3` PASS (`95 ms`).
- `vitest run --project node --repeats 5 dev/og-assets.test.ts`: `1/1` × 5 PASS (`104 ms`).
- Off-GPU `pnpm check --browser=none` and final `[chromium-slot]` `pnpm check` recorded on PR.
