// Reads the source snapshot written by scripts/fabric-source.mjs, and checks proposed edits against it.
import type { Env } from '../env.ts';
import { getEdgeCache, matchEdgeCacheResponse, putEdgeCacheResponse } from '../lib/edge-cache.ts';

const SOURCE_DIR = '/__fabric/';
const FABRIC_MAX_CHANGES = 50;
const MAX_SNAPSHOT_READS = 4;
const PATH_SEGMENT_RE = /^(?!\.{1,2}$)[A-Za-z0-9._@+-]+$/;

interface FabricManifest {
  readonly version: string;
  readonly files: Readonly<Record<string, string>>;
  readonly bundles: number;
  readonly assets: Readonly<Record<string, string>>;
}

type BundleEntry = { readonly text: string } | { readonly base64: string };

const manifests = new WeakMap<Fetcher, FabricManifest>();

async function readAsset(request: Request, env: Env, name: string): Promise<Response | null> {
  const res = await env.ASSETS.fetch(new Request(new URL(SOURCE_DIR + name, request.url)));
  if (res.ok && !(res.headers.get('Content-Type') ?? '').startsWith('text/html')) return res;
  await res.body?.cancel().catch(() => {});
  return null;
}

/** The snapshot's file list, or null in a build without one. */
export async function fabricManifest(request: Request, env: Env): Promise<FabricManifest | null> {
  const cached = manifests.get(env.ASSETS);
  if (cached) return cached;
  const res = await readAsset(request, env, 'manifest.json');
  if (!res) return null;
  const manifest = (await res.json()) as FabricManifest;
  manifests.set(env.ASSETS, manifest);
  return manifest;
}

/** One gzipped bundle, for copying the whole repository. */
export async function fabricBundle(request: Request, env: Env, index: number) {
  return (await readAsset(request, env, `bundle-${index}.gz`))?.arrayBuffer() ?? null;
}

/** The bundle that holds `path`. scripts/fabric-source.mjs makes the same calculation. */
function bundleOf(path: string, bundles: number): number {
  let sum = 0;
  for (let i = 0; i < path.length; i++) sum = (sum * 31 + path.charCodeAt(i)) >>> 0;
  return sum % bundles;
}

export async function fabricFile(
  request: Request,
  env: Env,
  manifest: FabricManifest,
  path: string,
): Promise<string | null> {
  if (!Object.hasOwn(manifest.files, path)) return null;
  const cache = getEdgeCache();
  const url = new URL(`${SOURCE_DIR}text`, request.url);
  url.search = new URLSearchParams({ version: manifest.version, path }).toString();
  const key = new Request(url);
  // Always read the full file, including for HEAD and suggestion validation.
  const hit = await matchEdgeCacheResponse(cache, key, key);
  if (hit) return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await hit.arrayBuffer());
  const packed = await fabricBundle(request, env, bundleOf(path, manifest.bundles));
  if (!packed) return null;
  const json = new Response(packed).body?.pipeThrough(new DecompressionStream('gzip'));
  const bundle = (await new Response(json).json()) as Record<string, BundleEntry>;
  const entry = Object.hasOwn(bundle, path) ? bundle[path] : undefined;
  if (!entry || !('text' in entry)) return null;
  if (cache) {
    await putEdgeCacheResponse(
      cache,
      key,
      new Response(entry.text, {
        headers: { 'Cache-Control': 'public, max-age=86400, immutable' },
      }),
    );
  }
  return entry.text;
}

export interface FabricChange {
  readonly path: string;
  readonly old?: string;
  readonly new: string | null;
}

type CheckedChanges =
  | { readonly ok: true; readonly changes: readonly FabricChange[] }
  | { readonly ok: false; readonly status: number; readonly error: string };

/** Applies edits in memory, in order, so one that does not fit is refused before it is stored. */
export async function checkFabricChanges(
  raw: readonly unknown[],
  exists: (path: string) => boolean,
  read: (path: string) => Promise<string | null>,
): Promise<CheckedChanges> {
  const bad = (error: string, status = 422) => ({ ok: false as const, status, error });
  if (raw.length > FABRIC_MAX_CHANGES)
    return bad(`Send at most ${FABRIC_MAX_CHANGES} changes`, 400);
  let reads = 0;
  const current = new Map<string, string | null>();
  const changes: FabricChange[] = [];
  for (const item of raw) {
    const { path, old, new: next } = (item ?? {}) as Record<string, unknown>;
    if (
      typeof path !== 'string' ||
      path.length > 200 ||
      !path.split('/').every((s) => PATH_SEGMENT_RE.test(s))
    ) {
      return bad('Each change needs a plain relative path', 400);
    }
    if ((old != null && typeof old !== 'string') || (next !== null && typeof next !== 'string')) {
      return bad(`${path}: "old" must be text, and "new" must be text or null`, 400);
    }
    if (!current.has(path)) {
      const existing = exists(path);
      if (existing && ++reads > MAX_SNAPSHOT_READS) {
        return bad(`Change at most ${MAX_SNAPSHOT_READS} existing files`, 400);
      }
      const text = existing ? await read(path) : null;
      if (existing && text === null) return bad(`${path}: could not be read just now`, 503);
      current.set(path, text);
    }
    const before = current.get(path) ?? null;
    if (next === null) {
      if (before === null) return bad(`${path}: there is no such file to delete`);
      current.set(path, null);
      changes.push({ path, new: null });
    } else if (typeof old !== 'string') {
      current.set(path, next);
      changes.push({ path, new: next });
    } else {
      const parts = old === '' || before === null ? [] : before.split(old);
      if (parts.length !== 2) {
        const found = Math.max(0, parts.length - 1);
        return bad(`${path}: "old" must be in the file exactly once, found ${found}`);
      }
      current.set(path, parts.join(next));
      changes.push({ path, old, new: next });
    }
  }
  return { ok: true, changes };
}
