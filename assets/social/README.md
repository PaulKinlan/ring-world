# Social & App Icon Assets (`#4823`)

Reproducible source scripts, prompts, and README records for Arcward's app icons and Open Graph / Twitter Card social preview imagery (`AGENTS.md` Rule 5).

## App Icons

- Source vector: `apps/web/public/icon.svg`
- Generator: `assets/social/generate-icons.ts` (zero-dependency 8×8 supersampled sRGB SVG-to-PNG rasterizer)
- Regenerate: `node --experimental-strip-types assets/social/generate-icons.ts`
- Verify outputs: `node --experimental-strip-types assets/social/generate-icons.ts --check`
- Outputs in `apps/web/public/`:
  - `favicon-32.png` (32×32 PNG favicon)
  - `apple-touch-icon.png` (180×180 PNG iOS home-screen icon)
  - `icon-192.png` (192×192 PNG PWA manifest icon)
  - `icon-512.png` (512×512 PNG PWA manifest icon, also maskable-safe)

## Open Graph & Social Preview Cards (`1200×630` JPEG)

- Key-art sources & prompts: `assets/social/sources/` (`og-hero-v1-dawn.jpg`, `og-hero-v2-twilight.jpg`, `sources/README.md`)
- Compositor & unit tests: `assets/social/compose-og-card.ts`, `assets/social/compose-og-card.test.ts`
- Real-engine WebGPU capture pipeline: `assets/social/capture-world-cards.ts` (detailed notes in `assets/social/OG-CARDS.md`)
- Outputs in `apps/web/public/og/`:
  - `home.jpg` (bare `/` hero card composited from `og-hero-v1-dawn.jpg`)
  - `world-small.jpg`, `world-tuned.jpg`, `world-bishop.jpg`, `world-orbital.jpg`, `world-great.jpg`, `world-island-three.jpg`, `world-island-three-banded.jpg`, `world-topopolis.jpg`, `world-dusk.jpg` (real Apple Metal 3 WebGPU vistas for `/r/*` and `/w/*`)
