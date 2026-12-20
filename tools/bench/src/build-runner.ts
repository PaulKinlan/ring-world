// Also run as a short-lived child for visual comparisons (#7107).
import { resolve } from 'node:path';
import { build, type Plugin } from 'vite';
import { benchFlagManifestPlugin } from './flag-manifest.ts';

// Vite starts independent Rolldown builds for ?worker&url imports. Even a small
// Rayon pool can hold several complete render/sim graphs at once (#7177).
export function workerBuildQueue() {
  let tail = Promise.resolve();
  return () => {
    let topLevel = false;
    let release: (() => void) | undefined;
    return [
      {
        name: 'arcward-bench-worker-queue',
        configResolved(config: object) {
          // Vite's internal bundleChain includes the worker itself. If unavailable,
          // skip queuing: a nested worker must never wait for its own parent.
          topLevel =
            'bundleChain' in config &&
            Array.isArray(config.bundleChain) &&
            config.bundleChain.length === 1;
        },
        async buildStart() {
          if (!topLevel) return;
          const previous = tail;
          tail = new Promise<void>((resolve) => {
            release = resolve;
          });
          await previous;
        },
        closeBundle() {
          release?.();
        },
      },
    ] satisfies [Plugin];
  };
}

export async function buildRunner(repoRoot: string, outDir: string): Promise<void> {
  const webRoot = resolve(repoRoot, 'apps/web');
  await build({
    root: webRoot,
    configFile: false,
    logLevel: 'error',
    define: { 'import.meta.env.ARCWARD_BUILD': JSON.stringify('bench') },
    worker: { format: 'es', plugins: workerBuildQueue() },
    plugins: [benchFlagManifestPlugin(repoRoot)],
    build: {
      outDir,
      emptyOutDir: false, // The server creates a fresh temporary directory for every build.
      minify: false,
      sourcemap: false,
      target: 'es2023',
      rolldownOptions: { input: { runner: resolve(webRoot, 'src/bench/runner.html') } },
    },
  });
}

if (import.meta.main) {
  const [, , repoRoot, outDir] = process.argv;
  if (!repoRoot || !outDir) throw new Error('Expected repo root and output directory');
  await buildRunner(repoRoot, outDir);
}
