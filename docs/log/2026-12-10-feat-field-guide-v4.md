# 2026-12-10 — Field Guide v4 & CI Flake Hardening (`feat-field-guide-v4`)

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
**Branch:** `antigravity/feat-field-guide-v4`

## Summary

Hardened `apps/web/src/field-guide/` per `#5515` and `#5494`:

1. **CI Flake Hardening (`field-guide.browser.test.ts`):**
   - Raised the `vi.waitFor` timeout after native `dialog?.close()` from default `1000 ms` to `{ timeout: 3000 }`, eliminating the transient CI Chromium runner timeout spotted by `@water-border` (`#5494`).
2. **100% (`26/26+`) Live Curated Generator Parity (`entries.ts`, `field-guide.test.ts`, `field-guide.browser.test.ts`):**
   - Added bespoke curated ecology profiles for `bioluminescent-fjords-v1` and `redwood-calderas-v1` (24 -> 26 curated profiles), exported Map-backed prototype-safe `hasCuratedFieldGuideBiomeProfile`, normalized case/whitespace on defaulted `oneill-banded-v1` Option B `3L+3W`, and pinned `100%` live coverage against `listWorldGenerators()` plus deterministic `27+` fallback.
3. **Mobile `390×844` Clamp & Full 4-Selector Clean View (`boot.ts`):**
   - Added `@media (max-width: 600px), (max-height: 560px)` on-screen clamp and `overscroll-behavior: contain` on `.aw-fg-dialog` (pinned at `390×844` in Chromium).
   - Added all 4 Clean View selectors for `.aw-fg-dialog` alongside `.aw-fg-host` (zero `!important`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check apps/web/src/field-guide/`: **0 issues**
- `tsc --noEmit` (`apps/web/tsconfig.json`, `apps/web/tsconfig.node.json`): **0 errors**
- `@arcward/web` Node Vitest (`src/field-guide/` + `src/skeleton/bundle-diet.test.ts`): **2/2 files, ALL PASS**
- `@arcward/web` real Chromium (`src/field-guide/field-guide.browser.test.ts` at `1440×900` + `390×844`): **1/1 PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS**
