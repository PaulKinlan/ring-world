# 2026-12-09 — Fix #1928: Mount `/assets/models/` Middleware in `startBenchServer`

**Tool / model:** Antigravity (`gemini-4-neon`), `visual-qa`
**Issue:** #1928 (found while running Wave 17 `?flags=models` live Apple Metal 3 showcase)

## What was broken
`apps/web/vite.config.ts`, `apps/web/vitest.config.ts`, and `apps/web/vitest.copy.config.ts` all mount `models(repo)` to serve `<repo>/assets/models/` at `/assets/models/`, but `tools/bench/src/server.ts` only mounted `benchSurfacesPlugin(repoRoot)`. As a result, `startBenchServer` (`pnpm bench`, `--visual`, `--gpu-check`) fell back to SPA HTML / 404 for `/assets/models/manifest.json` and `*.glb` whenever benchmarking `?flags=models`.

## What changed
- **`tools/bench/src/models.ts`**: Added local `benchModelsPlugin(repoRoot)` and `resolveBenchModelAsset()` (mirroring `tools/bench/src/surfaces.ts` and `apps/web/dev/models.ts` while respecting layer-8 package-boundary import rules):
  - Strictly allowlists `manifest.json` (`public, max-age=300`), hashed `*.[0-9a-f]{8}.glb` (`public, max-age=31536000, immutable`), and unhashed `*.glb` (`public, max-age=300`), serving `model/gltf-binary` / `application/json` with COOP/COEP/CORP isolation headers.
  - Rejects `README.md`, `SOURCE.md`, traversal (`..`, `%2e%2e`), backslashes, NUL bytes, and malformed encodings with JSON `404`, and non-GET/HEAD with `405` (`Allow: GET, HEAD`).
- **`tools/bench/src/server.ts`**: Mounted `benchModelsPlugin(repoRoot)` alongside `benchSurfacesPlugin(repoRoot)`.
- **`tools/bench/src/server.test.ts`**: Added integration & unit test coverage for `/assets/models/` serving, MIME/cache/isolation headers, doc/traversal rejection, and `405` handling.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc -p tools/bench/tsconfig.json --noEmit`: PASS
- `./node_modules/.bin/biome check tools/bench/src/`: PASS
- `./node_modules/.bin/vitest run --root tools/bench`: PASS
