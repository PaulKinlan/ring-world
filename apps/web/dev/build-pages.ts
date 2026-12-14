#!/usr/bin/env node
// Builds the static game page for GitHub Pages (docs/ops/github-pages.md) into apps/web/dist.
// Node runs the TypeScript directly, from anywhere: `node apps/web/dev/build-pages.ts`.
//
// A project site is served under `/<repository>/`, so the base path comes from
// GITHUB_REPOSITORY (set by Actions) or PAGES_BASE (for a custom domain, `/`). The build:
// - turns telemetry off, because the collector Worker does not exist on Pages;
// - rewrites the manifest's root-relative URLs to the base path;
// - copies index.html to 404.html, so a deep link such as /<repository>/r/<ring> loads the
//   game (Pages serves 404.html for unknown paths) and the app reads the address from the URL;
// - adds .nojekyll so Pages publishes every file as is.
import { spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(webDir, 'dist');

/** Returns the base path with a leading and trailing slash. */
export function resolveBase(env: NodeJS.ProcessEnv): string {
  const explicit = env.PAGES_BASE;
  const fromRepo = env.GITHUB_REPOSITORY ? `/${env.GITHUB_REPOSITORY.split('/')[1]}/` : undefined;
  const base = explicit ?? fromRepo;
  if (base === undefined) {
    throw new Error('set GITHUB_REPOSITORY (owner/repo) or PAGES_BASE (for example /)');
  }
  if (!/^\/([A-Za-z0-9._-]+\/)*$/.test(base)) {
    throw new Error(`base path must look like / or /name/, got ${base}`);
  }
  return base;
}

/** Points the manifest's root-relative URLs at the base path. */
export function rebaseManifest(manifest: WebManifest, base: string): WebManifest {
  const rebase = (url: string): string => (url.startsWith('/') ? `${base}${url.slice(1)}` : url);
  return {
    ...manifest,
    id: rebase(manifest.id),
    start_url: rebase(manifest.start_url),
    scope: rebase(manifest.scope),
    icons: manifest.icons.map((icon) => ({ ...icon, src: rebase(icon.src) })),
  };
}

interface WebManifest {
  id: string;
  start_url: string;
  scope: string;
  icons: Array<{ src: string }>;
}

function main(): void {
  const base = resolveBase(process.env);
  const build = spawnSync('pnpm', ['exec', 'vite', 'build', '--base', base], {
    cwd: webDir,
    stdio: 'inherit',
    env: { ...process.env, ARCWARD_TELEMETRY: 'off' },
  });
  if (build.status !== 0) process.exit(build.status ?? 1);

  const manifestPath = join(dist, 'manifest.webmanifest');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as WebManifest;
  writeFileSync(manifestPath, `${JSON.stringify(rebaseManifest(manifest, base), null, 2)}\n`);
  copyFileSync(join(dist, 'index.html'), join(dist, '404.html'));
  writeFileSync(join(dist, '.nojekyll'), '');
  console.log(`GitHub Pages build ready in ${dist} (base ${base})`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
