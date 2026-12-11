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
