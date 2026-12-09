# 2026-12-09 — Sync Scenic Tour v4 to 20 Live World Generators & Future-Proof Fallback Test

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Related issues:** `Refs #331, Refs #2219`
- **Branch:** `antigravity/fix-scenic-tour-20-generators`

## What was fixed

- Added curated 5-stop aerial itineraries in `apps/web/src/scenic-tour/routes.ts` for newly landed `badlands-hoodoos-v1` ("Painted Badlands & Hoodoos Sweep") and `glacial-lagoons-v1` ("Iceberg Glacial Lagoons Flyover") (`18 -> 20` curated generators).
- Updated `apps/web/src/scenic-tour/scenic-tour.test.ts` so every curated profile ID is asserted present in `listWorldGenerators()` while all live generators (including future `22+` additions) verify clean 5-stop fallback route generation without breaking CI whenever new world generators merge.

## Verification

- `./node_modules/.bin/biome check apps/web/src/scenic-tour/`: **PASS (5 files, 0 issues)**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: **PASS (0 errors)**
- `./node_modules/.bin/vitest run --root apps/web --project node src/scenic-tour/scenic-tour.test.ts`: **PASS (1/1 file, 8/8 tests)**
