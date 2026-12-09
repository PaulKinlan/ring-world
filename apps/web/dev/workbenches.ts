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

function hasCustomWorkbenchIndex(repo: string, pkg: string): boolean {
  if (!NAME.test(pkg)) return false;
  try {
    return statSync(join(repo, 'packages', pkg, 'workbench', 'index.html')).isFile();
  } catch {
    return false;
  }
}

export function workbenchIndex(list: Workbench[], only?: string): string {
  const shown = only ? list.filter((w) => w.pkg === only) : list;
  const groups = new Map<string, Workbench[]>();
  for (const w of shown) {
    const arr = groups.get(w.pkg);
    if (arr) arr.push(w);
    else groups.set(w.pkg, [w]);
  }

  const sections = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pkg, entries]) => {
      const hasHub = entries.some((w) => w.file === 'index.html');
      const pageEntries = entries.filter((w) => w.file !== 'index.html');
      const cards = entries
        .map((w) => {
          const href = `/wb/${w.pkg}/${w.file}`;
          const label = w.file === 'index.html' ? `${w.pkg} hub` : w.file.replace(/\.html$/, '');
          return `<a class="card" href="${escapeHtml(href)}"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(`${w.pkg}/${w.file}`)}</span></a>`;
        })
        .join('\n');
      const hubLink = hasHub
        ? `<a class="hub-link" href="${escapeHtml(`/wb/${pkg}/`)}">Open ${escapeHtml(pkg)} hub &#8594;</a>`
        : '';
      const countText = `${entries.length} ${entries.length === 1 ? 'page' : 'pages'}${pageEntries.length > 0 && hasHub ? ` (${pageEntries.length} standalone)` : ''}`;
      return `<section class="pkg">
  <div class="pkg-head">
    <div class="pkg-title"><h2>${escapeHtml(pkg)}</h2><span class="badge">${escapeHtml(countText)}</span></div>
    ${hubLink}
  </div>
  <div class="grid">${cards}</div>
</section>`;
    })
    .join('\n');

  const empty = only
    ? `<p class="empty">No workbench in <code>packages/${escapeHtml(only)}/workbench/</code> yet.</p>`
    : '<p class="empty">No workbenches yet. Add <code>packages/&lt;pkg&gt;/workbench/&lt;name&gt;.html</code>.</p>';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<link rel="icon" href="data:," />
<title>Arcward Workbenches${only ? ` · ${escapeHtml(only)}` : ''}</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #080c12;
    --surface: #111824;
    --surface-hover: #182334;
    --border: rgb(148 184 224 / 0.18);
    --border-strong: rgb(148 184 224 / 0.45);
    --text: #eef3fb;
    --muted: #98abc4;
    --accent: #6ec4ff;
    --badge-bg: rgb(110 196 255 / 0.14);
    font: 14px/1.45 system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    background:
      radial-gradient(circle at 18% 0%, rgb(38 78 130 / 0.24), transparent 52%),
      var(--bg);
    color: var(--text);
  }
  main { max-width: 1180px; margin: 0 auto; padding: 32px 24px 64px; }
  header {
    display: flex;
    flex-wrap: wrap;
    gap: 12px 20px;
    justify-content: space-between;
    align-items: flex-end;
    padding-bottom: 18px;
    border-bottom: 1px solid var(--border);
  }
  h1 { margin: 0 0 4px; font-size: 24px; letter-spacing: -0.02em; }
  .subtitle { margin: 0; color: var(--muted); font-size: 13px; }
  nav { display: flex; flex-wrap: wrap; gap: 10px; }
  nav a, .hub-link {
    display: inline-flex;
    align-items: center;
    padding: 7px 12px;
    border-radius: 7px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    text-decoration: none;
    font-size: 13px;
  }
  nav a:hover, .hub-link:hover {
    border-color: var(--border-strong);
    background: var(--surface-hover);
  }
  .hub-link { color: var(--accent); }
  .pkg { margin-top: 28px; }
  .pkg-head {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 12px;
  }
  .pkg-title { display: flex; align-items: center; gap: 10px; }
  h2 { margin: 0; font-size: 16px; text-transform: capitalize; }
  .badge {
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 12px;
    color: var(--accent);
    background: var(--badge-bg);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 12px;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 13px 15px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    text-decoration: none;
  }
  .card:hover {
    border-color: var(--border-strong);
    background: var(--surface-hover);
  }
  .card span { color: var(--muted); font-size: 12px; }
  a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .empty { margin-top: 24px; color: var(--muted); }
  @media (forced-colors: active) {
    .card, nav a, .hub-link { border: 1px solid CanvasText; }
  }
</style>
</head>
<body>
<main>
  <header>
    <div>
      <h1>Workbenches${only ? `: ${escapeHtml(only)}` : ''}</h1>
      <p class="subtitle">Auto-discovered from <code>packages/*/workbench/*.html</code> (${shown.length} total).</p>
    </div>
    <nav aria-label="Workbench navigation">
      <a href="/wb/">All workbenches</a>
      <a href="/">The game</a>
    </nav>
  </header>
  ${sections || empty}
</main>
</body>
</html>`;
}

/**
 * Serves workbenches. Runs before the Cloudflare plugin, so the collector Worker still
 * answers every request and adds the isolation headers. The Worker's asset lookup only
 * finds real files, so generated index pages are written to `cacheDir` and served from there.
 */
export function workbenches(repo: string, cacheDir: string): Plugin {
  return {
    name: 'arcward-workbenches',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        const index = /^\/wb(?:\/([a-z0-9][a-z0-9-]*))?(\/?)([?#].*)?$/.exec(url);
        if (index) {
          const only = index[1];
          const slash = index[2] ?? '';
          const rawQuery = index[3] ?? '';
          const safeQuery = rawQuery.startsWith('?') ? rawQuery.replace(/[\r\n]/g, '') : '';
          if (!slash) {
            res.statusCode = 302;
            res.setHeader('Location', `/wb${only ? `/${only}` : ''}/${safeQuery}`);
            res.end();
            return;
          }
          if (only && hasCustomWorkbenchIndex(repo, only)) {
            const customTarget = workbenchTarget(repo, `/wb/${only}/index.html${safeQuery}`);
            if (customTarget) {
              req.url = customTarget;
              next();
              return;
            }
          }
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
