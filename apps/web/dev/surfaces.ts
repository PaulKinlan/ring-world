// Serves the committed terrain surface texture library (`assets/surfaces/`) at
// `/assets/surfaces/` during `pnpm dev` / `pnpm wb` / `pnpm bench`, and copies its
// runtime files (`manifest.json`, `1k/`, `2k/`) into `dist/assets/surfaces/` during
// `vite build` for Cloudflare Workers Static Assets deployment (#569).
import {
  cpSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

export const SURFACES_URL_PREFIX = '/assets/surfaces/';
export const SURFACES_MANIFEST_CACHE = 'public, max-age=300';
export const SURFACES_TEXTURE_CACHE = 'public, max-age=31536000, immutable';

const FRONDS_URL_PREFIX = '/assets/flora/fronds/';
const FROND_TEXTURE_RE = /^([a-z0-9-]+)\/\1\.(?:at|normal)\.(?:ktx2|png)$/;
const TEXTURE_REL_RE =
  /^(?:1k\/(?:bc\/[a-zA-Z0-9._-]+\.ktx2|fallback\/[a-zA-Z0-9._-]+\.png)|2k\/bc\/[a-zA-Z0-9._-]+\.ktx2)$/;

export interface ResolvedSurfaceAsset {
  filePath: string;
  relPath: string;
  contentType: string;
  cacheControl: string;
}

/**
 * Resolves a `/assets/surfaces/<rel>` URL to an allowlisted file under `surfacesRoot`,
 * or returns `null` when the path is outside the prefix, invalid, or disallowed (e.g. README.md
 * or `..` traversal).
 */
export function resolveSurfaceAsset(
  surfacesRoot: string,
  url: string,
): ResolvedSurfaceAsset | null {
  return resolveTextureAsset(surfacesRoot, url, SURFACES_URL_PREFIX, TEXTURE_REL_RE);
}

export function resolveFrondAsset(root: string, url: string): ResolvedSurfaceAsset | null {
  return resolveTextureAsset(root, url, FRONDS_URL_PREFIX, FROND_TEXTURE_RE);
}

function resolveTextureAsset(
  root: string,
  url: string,
  prefix: string,
  texturePattern: RegExp,
): ResolvedSurfaceAsset | null {
  const pathEnd = url.search(/[?#]/);
  const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
  if (!rawPath.startsWith(prefix)) return null;

  let relPath: string;
  try {
    relPath = decodeURIComponent(rawPath.slice(prefix.length));
  } catch {
    return null;
  }
  if (relPath === '' || relPath.includes('\\') || relPath.includes('\0')) return null;
  const segments = relPath.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;

  let contentType: string;
  let cacheControl: string;
  if (relPath === 'manifest.json') {
    contentType = 'application/json; charset=utf-8';
    cacheControl = SURFACES_MANIFEST_CACHE;
  } else {
    if (!texturePattern.test(relPath)) return null;
    contentType = relPath.endsWith('.ktx2') ? 'image/ktx2' : 'image/png';
    cacheControl = SURFACES_TEXTURE_CACHE;
  }

  const rootAbs = resolve(root);
  const filePath = resolve(rootAbs, relPath);
  if (!filePath.startsWith(`${rootAbs}${sep}`)) return null;
  return { filePath, relPath, contentType, cacheControl };
}

/**
 * Copies the runtime surface library (`manifest.json`, `1k/`, `2k/`, excluding docs like
 * `README.md`) from `surfacesRoot` into `<outDir>/assets/surfaces/`. Returns the number of
 * files copied.
 */
export function copySurfaceAssets(surfacesRoot: string, outDir: string): number {
  if (!existsSync(surfacesRoot)) return 0;
  const destRoot = join(outDir, 'assets', 'surfaces');
  mkdirSync(destRoot, { recursive: true });
  let copied = 0;

  const manifestSrc = join(surfacesRoot, 'manifest.json');
  if (existsSync(manifestSrc)) {
    cpSync(manifestSrc, join(destRoot, 'manifest.json'));
    copied++;
  }

  for (const tier of ['1k', '2k'] as const) {
    const tierSrc = join(surfacesRoot, tier);
    if (!existsSync(tierSrc)) continue;
    const tierDest = join(destRoot, tier);
    cpSync(tierSrc, tierDest, {
      recursive: true,
      filter: (src) => !(tier === '2k' && src.endsWith(`${sep}fallback`)),
    });
    copied += countFiles(tierDest);
  }
  return copied;
}

function countFiles(dir: string): number {
  let n = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) n += countFiles(full);
    else if (entry.isFile()) n++;
  }
  return n;
}

/** Frond directories mix runtime textures with generation prompts and source notes. */
export function copyFrondAssets(root: string, outDir: string): void {
  const dest = join(outDir, FRONDS_URL_PREFIX);
  cpSync(root, dest, {
    recursive: true,
    filter(src) {
      const path = relative(root, src).split(sep).join('/');
      const entry = lstatSync(src);
      if (entry.isDirectory()) return path === '' || /^[a-z0-9-]+$/.test(path);
      return entry.isFile() && (path === 'manifest.json' || FROND_TEXTURE_RE.test(path));
    },
  });
}

/** Serve terrain and frond textures in dev and stage both for Workers Static Assets. */
export function surfaces(repo: string): Plugin {
  const surfacesRoot = resolve(repo, 'assets', 'surfaces');
  const frondsRoot = resolve(repo, 'assets/flora/fronds');
  let outDir = '';
  let isBuild = false;

  return {
    name: 'arcward-surfaces',
    configResolved(cfg) {
      isBuild = cfg.command === 'build';
      outDir = resolve(cfg.root, cfg.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        const pathEnd = url.search(/[?#]/);
        const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
        const isFrond = rawPath.startsWith(FRONDS_URL_PREFIX);
        if (!isFrond && !rawPath.startsWith(SURFACES_URL_PREFIX)) {
          next();
          return;
        }

        const method = (req.method ?? 'GET').toUpperCase();
        // Match the collector Worker's isolation headers so COEP-isolated workers can fetch
        // textures cleanly in local dev without CORP blocks.
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');

        if (method !== 'GET' && method !== 'HEAD') {
          res.statusCode = 405;
          res.setHeader('Allow', 'GET, HEAD');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"method not allowed"}');
          return;
        }

        const asset = isFrond
          ? resolveFrondAsset(frondsRoot, url)
          : resolveSurfaceAsset(surfacesRoot, url);
        if (!asset) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"not found"}');
          return;
        }

        let size: number;
        try {
          const st = statSync(asset.filePath);
          if (!st.isFile()) throw new Error('not a file');
          size = st.size;
        } catch {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"not found"}');
          return;
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', asset.contentType);
        res.setHeader('Content-Length', String(size));
        res.setHeader('Cache-Control', asset.cacheControl);
        if (method === 'HEAD') {
          res.end();
          return;
        }
        const stream = createReadStream(asset.filePath);
        res.on('close', () => {
          if (!res.writableEnded) stream.destroy();
        });
        stream.on('error', () => {
          if (!res.headersSent) {
            res.statusCode = 500;
            res.end();
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
      });
    },
    closeBundle() {
      if (!isBuild || !outDir) return;
      copySurfaceAssets(surfacesRoot, outDir);
      copyFrondAssets(frondsRoot, outDir);
    },
  };
}
