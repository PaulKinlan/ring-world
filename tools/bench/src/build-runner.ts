// Also run as a short-lived child for visual comparisons (#7107).
import { resolve } from 'node:path';
import { build } from 'vite';
import { benchFlagManifestPlugin } from './flag-manifest.ts';

export async function buildRunner(repoRoot: string, outDir: string): Promise<void> {
  const webRoot = resolve(repoRoot, 'apps/web');
  await build({
    root: webRoot,
    configFile: false,
    logLevel: 'error',
    define: { 'import.meta.env.ARCWARD_BUILD': JSON.stringify('bench') },
    worker: { format: 'es' },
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
