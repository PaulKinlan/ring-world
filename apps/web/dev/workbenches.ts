// Workbench discovery (plan: "found by the dev server from packages/*/workbench/*.html,
// so adding one edits no config"). /wb/ lists them; /wb/<pkg>/<file> serves
// packages/<pkg>/workbench/<file> through Vite, so its TypeScript is compiled as usual.
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

export interface Workbench {
  pkg: string;
  file: string;
}

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const PATH = /^\/wb\/([a-z0-9][a-z0-9-]*)\/([^?#]*)([?#].*)?$/;

/** Every packages/<pkg>/workbench/<name>.html, sorted. */
export function findWorkbenches(repo: string): Workbench[] {
  const pkgs = join(repo, 'packages');
  if (!existsSync(pkgs)) return [];
  const out: Workbench[] = [];
  for (const pkg of readdirSync(pkgs).sort()) {
    const dir = join(pkgs, pkg, 'workbench');
    if (!NAME.test(pkg) || !existsSync(dir)) continue;
    try {
      if (!statSync(dir).isDirectory()) continue;
      for (const file of readdirSync(dir).sort()) {
        if (file.endsWith('.html')) out.push({ pkg, file });
      }
    } catch {
      // Ignore unreadable or non-directory workbench paths.
    }
  }
  return out;
}

/** The /@fs URL Vite serves for a /wb/ path, or undefined if the path is not a workbench file. */
export function workbenchTarget(repo: string, url: string): string | undefined {
  const m = PATH.exec(url);
  if (!m) return undefined;
  const [, pkg = '', rest = '', query = ''] = m;
  let decoded = rest;
  try {
    for (let pass = 0; pass < 2; pass++) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
  } catch {
    return undefined;
  }
  if (decoded === '' || decoded.includes('\\') || decoded.includes('\0')) return undefined;
  if (decoded.split('/').some((p) => p === '' || p === '..' || p === '.')) return undefined;
  const wbRoot = resolve(repo, 'packages', pkg, 'workbench');
  const filePath = resolve(wbRoot, decoded);
  if (!filePath.startsWith(`${wbRoot}${sep}`)) return undefined;
  return `/@fs${filePath}${query}`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function workbenchIndex(list: Workbench[], only?: string): string {
  const shown = only ? list.filter((w) => w.pkg === only) : list;
  const items = shown
    .map((w) => {
      const href = `/wb/${w.pkg}/${w.file}`;
      return `<li><a href="${escapeHtml(href)}">${escapeHtml(`${w.pkg}/${w.file}`)}</a></li>`;
    })
    .join('\n');
  const empty = only
    ? `<p>No workbench in packages/${escapeHtml(only)}/workbench/ yet.</p>`
    : '<p>No workbenches yet. Add packages/&lt;pkg&gt;/workbench/&lt;name&gt;.html.</p>';
  return `<!doctype html><meta charset="utf-8"><title>Arcward workbenches</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:2rem}</style>
<h1>Workbenches${only ? `: ${escapeHtml(only)}` : ''}</h1>
${items ? `<ul>${items}</ul>` : empty}
<p><a href="/wb/">All workbenches</a> · <a href="/">The game</a></p>`;
}

/**
 * Serves workbenches. Runs before the Cloudflare plugin, so the collector Worker still
 * answers every request and adds the isolation headers. The Worker's asset lookup only
 * finds real files, so the index pages are written to `cacheDir` and served from there.
 */
export function workbenches(repo: string, cacheDir: string): Plugin {
  return {
    name: 'arcward-workbenches',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url ?? '';
        const index = /^\/wb(?:\/([a-z0-9][a-z0-9-]*))?\/?(?:[?#].*)?$/.exec(url);
        if (index) {
          const only = index[1];
          const file = join(cacheDir, `${only ?? 'all'}.html`);
          mkdirSync(cacheDir, { recursive: true });
          writeFileSync(file, workbenchIndex(findWorkbenches(repo), only));
          req.url = `/@fs${file}`;
        } else {
          const target = workbenchTarget(repo, url);
          if (target) req.url = target;
        }
        next();
      });
    },
  };
}
