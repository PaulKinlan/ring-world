// Visual suite server delegating to the shared pre-bundled bench server (`#2048`).
import { REPO_ROOT } from '../src/discover.ts';
import { type ResolvedBenchModelAsset, resolveBenchModelAsset } from '../src/models.ts';
import { type BenchServer, startPrebundledBenchServer } from '../src/server.ts';

/**
 * Resolves an allowlisted `/assets/models/<rel>` request under `modelsRoot`, returning `null`
 * for disallowed filenames (`README.md`, `SOURCE.md`), traversal, or malformed paths.
 */
export function resolveVisualModelAsset(
  modelsRoot: string,
  url: string,
): ResolvedBenchModelAsset | null {
  return resolveBenchModelAsset(modelsRoot, url);
}

/**
 * Builds `apps/web/src/bench/runner.html` once into a temporary directory and serves the
 * bundled static assets + `/assets/surfaces/` + `/assets/models/` with COOP/COEP headers.
 */
export async function startVisualServer(repoRoot: string = REPO_ROOT): Promise<BenchServer> {
  return startPrebundledBenchServer(repoRoot, {
    tempPrefix: 'arcward-visual-bundle-',
    isolateBuild: true,
  });
}
