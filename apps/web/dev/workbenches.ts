// Workbench discovery (plan: "found by the dev server from packages/*/workbench/*.html,
// so adding one edits no config"). /wb/ lists them; /wb/<pkg>/<file> serves
// packages/<pkg>/workbench/<file> through Vite, so its TypeScript is compiled as usual.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';

export interface Workbench {
  pkg: string;
  file: string;
}

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const PATH = /^\/wb\/([a-z0-9][a-z0-9-]*)\/([^?#]*)([?#].*)?$/;
const SRC_PATH = /^\/wb\/src\/([^?#]*)([?#].*)?$/;
const REFERER_WB_PKG = /^\/wb\/([a-z0-9][a-z0-9-]*)\//;
const HTML_TOKEN_RE =
  /<!--[\s\S]*?-->|<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script>|<link\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
const ATTR_REF_RE = /(\b(src|href)\s*=\s*)(["'])([^"']*)\3/gi;
const VITE_NON_PAGE_QUERY_RE = /(?:^|[?&])(?:html-proxy|raw|url|inline|import|direct)(?:=|&|$)/;

/** Decodes a URL subpath safely and rejects traversal, backslashes, NUL bytes, and empty segments. */
function decodeSafeSubpath(raw: string): string | undefined {
  let decoded = raw;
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
  return decoded;
}

/** Resolves a subpath strictly inside `packages/<pkg>/<subdir>`, returning the absolute path or undefined. */
function resolvePackageFile(
  repo: string,
  pkg: string,
  subdir: 'workbench' | 'src',
  rawSubpath: string,
): { readonly filePath: string; readonly decoded: string } | undefined {
  if (!NAME.test(pkg) || pkg === 'src') return undefined;
  const decoded = decodeSafeSubpath(rawSubpath);
  if (!decoded) return undefined;
  const pkgRoot = resolve(repo, 'packages', pkg);
  const appWbRoot = resolve(repo, 'apps', 'web', 'workbench', pkg);
  let rootDir: string;
  if (existsSync(join(pkgRoot, 'workbench'))) {
    rootDir = resolve(pkgRoot, subdir);
  } else if (existsSync(appWbRoot)) {
    rootDir =
      subdir === 'workbench' ? appWbRoot : resolve(repo, 'apps', 'web', 'src', 'workbench', pkg);
  } else {
    rootDir = resolve(pkgRoot, subdir);
  }
  const filePath = resolve(rootDir, decoded);
  if (!filePath.startsWith(`${rootDir}${sep}`)) return undefined;
  return { filePath, decoded };
}

/** Every packages/<pkg>/workbench/<name>.html and apps/web/workbench/<name>/index.html, sorted. */
export function findWorkbenches(repo: string): Workbench[] {
  const out: Workbench[] = [];
  const seenPkgs = new Set<string>();
  const pkgs = join(repo, 'packages');
  if (existsSync(pkgs)) {
    for (const pkg of readdirSync(pkgs).sort()) {
      const dir = join(pkgs, pkg, 'workbench');
      if (!NAME.test(pkg) || !existsSync(dir)) continue;
      try {
        if (!statSync(dir).isDirectory()) continue;
        seenPkgs.add(pkg);
        for (const file of readdirSync(dir).sort()) {
          if (file.endsWith('.html')) out.push({ pkg, file });
        }
      } catch {
        // Ignore unreadable or non-directory workbench paths.
      }
    }
  }
  const appWbs = join(repo, 'apps', 'web', 'workbench');
  if (existsSync(appWbs)) {
    for (const appWb of readdirSync(appWbs).sort()) {
      if (!NAME.test(appWb) || appWb === 'src' || seenPkgs.has(appWb)) continue;
      const dir = join(appWbs, appWb);
      try {
        if (!statSync(dir).isDirectory()) continue;
        for (const file of readdirSync(dir).sort()) {
          if (file.endsWith('.html')) out.push({ pkg: appWb, file });
        }
      } catch {
        // Ignore unreadable or non-directory workbench paths.
      }
    }
  }
  return out.sort((a, b) => a.pkg.localeCompare(b.pkg) || a.file.localeCompare(b.file));
}

/** The /@fs URL Vite serves for a /wb/ path, or undefined if the path is not a workbench file. */
export function workbenchTarget(repo: string, url: string): string | undefined {
  const m = PATH.exec(url);
  if (!m) return undefined;
  const [, pkg = '', rest = '', query = ''] = m;
  const resolved = resolvePackageFile(repo, pkg, 'workbench', rest);
  if (!resolved) return undefined;
  return `/@fs${resolved.filePath}${query}`;
}

/**
 * Resolves a `/wb/src/<file>` request back to `packages/<pkg>/src/<file>` when the request's
 * `Referer` identifies the owning `/wb/<pkg>/...` workbench (fallback for runtime fetches or
 * direct relative-URL requests alongside HTML transformation, #4982).
 */
export function workbenchSrcTarget(
  repo: string,
  url: string,
  referer: string | undefined,
): string | undefined {
  if (!referer) return undefined;
  const srcMatch = SRC_PATH.exec(url);
  if (!srcMatch) return undefined;
  let refPathname: string;
  try {
    refPathname = new URL(referer, 'http://localhost').pathname;
  } catch {
    return undefined;
  }
  const refMatch = REFERER_WB_PKG.exec(refPathname);
  if (!refMatch) return undefined;
  const pkg = refMatch[1] ?? '';
  const [, rest = '', query = ''] = srcMatch;
  const resolved = resolvePackageFile(repo, pkg, 'src', rest);
  if (!resolved) return undefined;
  return `/@fs${resolved.filePath}${query}`;
}

function rewriteTagAttrs(
  attrs: string,
  expectedAttr: 'src' | 'href',
  repo: string,
  pkg: string,
): string {
  return attrs.replace(
    ATTR_REF_RE,
    (full, prefix: string, attrName: string, quote: string, rawRef: string) => {
      if (attrName.toLowerCase() !== expectedAttr) return full;
      const suffixIdx = rawRef.search(/[?#]/);
      const rawPath = suffixIdx >= 0 ? rawRef.slice(0, suffixIdx) : rawRef;
      const rawSuffix = suffixIdx >= 0 ? rawRef.slice(suffixIdx) : '';

      let rel: string | undefined;
      let requireExists = false;
      if (rawPath.startsWith('../src/')) {
        rel = rawPath.slice('../src/'.length);
      } else if (rawPath.startsWith('/src/')) {
        rel = rawPath.slice('/src/'.length);
        requireExists = true;
      } else {
        return full;
      }

      const resolved = resolvePackageFile(repo, pkg, 'src', rel);
      if (!resolved) return full;
      if (requireExists && !existsSync(resolved.filePath)) return full;
      return `${prefix}${quote}/@fs${resolved.filePath}${rawSuffix}${quote}`;
    },
  );
}

/**
 * Rewrites `<script src="../src/...">`, `<script src="/src/...">`, and `<link href="...">`
 * references inside a package workbench HTML page to `/@fs` URLs pointing into
 * `packages/<pkg>/src/` so they resolve cleanly under `/wb/<pkg>/<name>.html` (#4982).
 * Comments and inline `<script>` bodies are left untouched so Vite handles inline imports.
 */
export function rewriteWorkbenchHtml(html: string, repo: string, pkg: string): string {
  if (!NAME.test(pkg) || pkg === 'src') return html;
  return html.replace(
    HTML_TOKEN_RE,
    (
      token: string,
      scriptAttrs: string | undefined,
      scriptBody: string | undefined,
      linkAttrs: string | undefined,
    ) => {
      if (scriptAttrs !== undefined && scriptBody !== undefined) {
        const nextAttrs = rewriteTagAttrs(scriptAttrs, 'src', repo, pkg);
        return nextAttrs === scriptAttrs ? token : `<script${nextAttrs}>${scriptBody}</script>`;
      }
      if (linkAttrs !== undefined) {
        const nextAttrs = rewriteTagAttrs(linkAttrs, 'href', repo, pkg);
        return nextAttrs === linkAttrs ? token : `<link${nextAttrs}>`;
      }
      return token;
    },
  );
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

function hasCustomWorkbenchIndex(repo: string, pkg: string): boolean {
  if (!NAME.test(pkg) || pkg === 'src') return false;
  try {
    if (statSync(join(repo, 'packages', pkg, 'workbench', 'index.html')).isFile()) return true;
  } catch {
    // Check app-hosted workbenches (`apps/web/workbench/<name>/index.html`) next.
  }
  try {
    return (
      !existsSync(join(repo, 'packages', pkg, 'workbench')) &&
      statSync(join(repo, 'apps', 'web', 'workbench', pkg, 'index.html')).isFile()
    );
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

function sanitizeQuery(rawQuery: string): string {
  if (!rawQuery.startsWith('?')) return '';
  const hashIdx = rawQuery.indexOf('#');
  const queryOnly = hashIdx >= 0 ? rawQuery.slice(0, hashIdx) : rawQuery;
  return queryOnly.replace(/[\r\n]/g, '');
}

function writeIfChanged(filePath: string, content: string): void {
  try {
    if (readFileSync(filePath, 'utf8') === content) return;
  } catch {
    // File does not exist yet.
  }
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

/**
 * Transforms a workbench `.html` file through `rewriteWorkbenchHtml` and Vite's
 * `transformIndexHtml` (resolving inline `<script type="module">` imports such as
 * `../src/...` and `@arcward/*` relative to the original workbench file on disk) and
 * caches the resulting HTML under `cacheDir/pages/<pkg>/...` so the collector Worker
 * still serves it with full COOP/COEP/CORP/Reporting headers (#4982).
 */
async function prepareWorkbenchHtml(
  server: Pick<ViteDevServer, 'transformIndexHtml'>,
  repo: string,
  cacheDir: string,
  pkg: string,
  decodedFile: string,
  filePath: string,
  originalUrl: string,
): Promise<string> {
  const rawHtml = readFileSync(filePath, 'utf8');
  const rewritten = rewriteWorkbenchHtml(rawHtml, repo, pkg);
  const transformed = await server.transformIndexHtml(`/@fs${filePath}`, rewritten, originalUrl);
  const cachedRoot = resolve(cacheDir, 'pages', pkg);
  const cachedFile = resolve(cachedRoot, decodedFile);
  if (!cachedFile.startsWith(`${cachedRoot}${sep}`)) {
    throw new Error(`Invalid cached workbench path for ${pkg}/${decodedFile}`);
  }
  writeIfChanged(cachedFile, transformed);
  return `/@fs${cachedFile}`;
}

/**
 * Serves workbenches. Runs before the Cloudflare plugin, so the collector Worker still
 * answers every request and adds the isolation headers. The Worker's asset lookup only
 * finds real files, so generated index pages and Vite-transformed workbench HTML pages
 * are written to `cacheDir` and served from there.
 */
export function workbenches(repo: string, cacheDir: string): Plugin {
  return {
    name: 'arcward-workbenches',
    configureServer(server) {
      const canTransformHtml = typeof server.transformIndexHtml === 'function';

      const serveHtmlOrFallback = (
        req: { url?: string; method?: string },
        next: (err?: unknown) => void,
        pkg: string,
        decodedFile: string,
        filePath: string,
        safeQuery: string,
        originalUrl: string,
      ): boolean => {
        const isGetOrHead = !req.method || req.method === 'GET' || req.method === 'HEAD';
        if (
          !canTransformHtml ||
          !isGetOrHead ||
          !decodedFile.endsWith('.html') ||
          VITE_NON_PAGE_QUERY_RE.test(safeQuery)
        ) {
          return false;
        }
        try {
          if (!statSync(filePath).isFile()) return false;
        } catch {
          return false;
        }
        void prepareWorkbenchHtml(
          server,
          repo,
          cacheDir,
          pkg,
          decodedFile,
          filePath,
          originalUrl,
        ).then(
          (cachedUrl) => {
            req.url = `${cachedUrl}${safeQuery}`;
            next();
          },
          (err) => {
            next(err);
          },
        );
        return true;
      };

      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        const index = /^\/wb(?:\/([a-z0-9][a-z0-9-]*))?(\/?)([?#].*)?$/.exec(url);
        if (index) {
          const only = index[1];
          const slash = index[2] ?? '';
          const rawQuery = index[3] ?? '';
          const safeQuery = sanitizeQuery(rawQuery);
          if (!slash) {
            res.statusCode = 302;
            res.setHeader('Location', `/wb${only ? `/${only}` : ''}/${safeQuery}`);
            res.end();
            return;
          }
          if (only && hasCustomWorkbenchIndex(repo, only)) {
            const customResolved = resolvePackageFile(repo, only, 'workbench', 'index.html');
            if (customResolved) {
              if (
                serveHtmlOrFallback(
                  req,
                  next,
                  only,
                  customResolved.decoded,
                  customResolved.filePath,
                  safeQuery,
                  url,
                )
              ) {
                return;
              }
              req.url = `/@fs${customResolved.filePath}${safeQuery}`;
              next();
              return;
            }
          }
          const file = join(cacheDir, `${only ?? 'all'}.html`);
          writeIfChanged(file, workbenchIndex(findWorkbenches(repo), only));
          req.url = `/@fs${file}`;
          next();
          return;
        }

        const rawReferer = req.headers?.referer;
        const referer = Array.isArray(rawReferer) ? rawReferer[0] : rawReferer;
        const srcTarget = workbenchSrcTarget(repo, url, referer);
        if (srcTarget) {
          req.url = srcTarget;
          next();
          return;
        }

        const m = PATH.exec(url);
        if (m) {
          const [, pkg = '', rest = '', rawQuery = ''] = m;
          const resolved = resolvePackageFile(repo, pkg, 'workbench', rest);
          if (resolved) {
            const safeQuery = sanitizeQuery(rawQuery);
            if (
              serveHtmlOrFallback(
                req,
                next,
                pkg,
                resolved.decoded,
                resolved.filePath,
                safeQuery,
                url,
              )
            ) {
              return;
            }
            req.url = `/@fs${resolved.filePath}${rawQuery}`;
          }
        }
        next();
      });
    },
  };
}
