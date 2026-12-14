import { afterEach, describe, expect, it } from 'vitest';
import { createOfflineCacheManager, OFFLINE_CACHE_NAME } from './offline-cache/cache.ts';
import {
  buildCacheNameFor,
  createSwFetchHandler,
  purgeOldCaches,
  SW_BUILD_CACHE_PREFIX,
  SW_IMMUTABLE_CACHE_NAME,
  SW_MANIFEST_CACHE_NAME,
  type SwFetchEvent,
} from './sw.ts';

async function cleanupTestCaches(): Promise<void> {
  if (typeof caches === 'undefined') return;
  const names = await caches.keys();
  for (const name of names) {
    if (name.startsWith('arcward-')) {
      await caches.delete(name);
    }
  }
}

async function cleanupTestSwRegistrations(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    for (const reg of regs) {
      await reg.unregister();
    }
  } catch {
    // Ignore restricted Service Worker environments.
  }
}

afterEach(async () => {
  await cleanupTestSwRegistrations();
  await cleanupTestCaches();
});

describe('COOP/COEP-safe Service Worker (real Chromium)', () => {
  it('registers & activates real SW in Chromium without breaking crossOriginIsolated / SharedArrayBuffer, caches real manifests & assets, and shares bucket with offline-cache', async () => {
    const isolatedBefore = window.crossOriginIsolated;
    const isIsolatedProject = isolatedBefore === true;

    // 1. Register the real Service Worker module in Chromium and confirm it activates cleanly.
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.register('/src/sw.ts', {
        type: 'module',
        scope: '/src/',
        updateViaCache: 'none',
      });
      const worker = reg.installing ?? reg.waiting ?? reg.active;
      expect(worker).not.toBeNull();
      if (worker && worker.state !== 'activated') {
        await new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(
            () => reject(new Error(`SW stuck in state=${worker.state}`)),
            10_000,
          );
          const onChange = () => {
            if (worker.state === 'activated') {
              window.clearTimeout(timer);
              worker.removeEventListener('statechange', onChange);
              resolve();
            } else if (worker.state === 'redundant') {
              window.clearTimeout(timer);
              worker.removeEventListener('statechange', onChange);
              reject(new Error('SW became redundant during activation'));
            }
          };
          worker.addEventListener('statechange', onChange);
          onChange();
        });
      }

      // Ping live SW over MessageChannel to confirm message loop & Cache Storage access.
      const activeWorker = reg.active;
      expect(activeWorker).not.toBeNull();
      const statsReply = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const ch = new MessageChannel();
        const timer = window.setTimeout(() => reject(new Error('SW stats reply timed out')), 5_000);
        ch.port1.onmessage = (ev) => {
          window.clearTimeout(timer);
          resolve(ev.data as Record<string, unknown>);
        };
        activeWorker?.postMessage({ type: 'ARCWARD_SW_STATS' }, [ch.port2]);
      });
      expect(statsReply.ok).toBe(true);
      expect(statsReply.cacheNames).toEqual([SW_IMMUTABLE_CACHE_NAME, SW_MANIFEST_CACHE_NAME]);
    }

    // 2. Verify COOP/COEP isolation & SharedArrayBuffer remain intact after SW registration!
    expect(window.crossOriginIsolated).toBe(isolatedBefore);
    if (isIsolatedProject) {
      expect(window.crossOriginIsolated).toBe(true);
      const sab = new SharedArrayBuffer(16);
      expect(sab.byteLength).toBe(16);
    }

    // 3. Exercise Tier 2 Network-First against real /assets/models/manifest.json in real CacheStorage.
    const origin = window.location.origin;
    let netCalls = 0;
    const wrappedFetch: typeof fetch = async (input, init) => {
      netCalls++;
      return fetch(input, init);
    };
    const onFetch = createSwFetchHandler({
      origin,
      caches,
      fetchFn: wrappedFetch,
      isolated: isIsolatedProject,
    });

    const invoke = async (req: Request): Promise<{ handled: boolean; res: Response | null }> => {
      const box: { resP: Promise<Response> | null } = { resP: null };
      const waits: Promise<unknown>[] = [];
      const ev: SwFetchEvent = {
        request: req,
        respondWith(r) {
          box.resP = Promise.resolve(r);
        },
        waitUntil(p) {
          waits.push(Promise.resolve(p));
        },
      };
      const handled = onFetch(ev);
      const res = box.resP ? await box.resP : null;
      await Promise.all(waits);
      return { handled, res };
    };

    const manifestUrl = `${origin}/assets/models/manifest.json`;
    const m1 = await invoke(new Request(manifestUrl));
    expect(m1.handled).toBe(true);
    expect(m1.res?.status).toBe(200);
    expect(m1.res?.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    if (isIsolatedProject) {
      expect(m1.res?.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    }
    const manifestJson = (await m1.res?.json()) as { models?: unknown[] };
    expect(Array.isArray(manifestJson.models)).toBe(true);
    expect(netCalls).toBe(1);

    // 4. Exercise Tier 1 Cache-First with real CacheStorage: 2nd request must hit cache (0 network calls).
    let assetNetCalls = 0;
    const assetHandler = createSwFetchHandler({
      origin,
      caches,
      isolated: isIsolatedProject,
      fetchFn: async () => {
        assetNetCalls++;
        return new Response(new Uint8Array([0x67, 0x6c, 0x54, 0x46]), {
          status: 200,
          headers: {
            'Content-Type': 'model/gltf-binary',
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'Cross-Origin-Resource-Policy': 'same-origin',
          },
        });
      },
    });
    const glbUrl = `${origin}/assets/models/ruin/test-plinth.a1b2c3d4.glb`;
    const runAsset = async (): Promise<Response | null> => {
      const box: { resP: Promise<Response> | null } = { resP: null };
      const waits: Promise<unknown>[] = [];
      assetHandler({
        request: new Request(glbUrl),
        respondWith(r) {
          box.resP = Promise.resolve(r);
        },
        waitUntil(p) {
          waits.push(Promise.resolve(p));
        },
      });
      const res = box.resP ? await box.resP : null;
      await Promise.all(waits);
      return res;
    };
    const g1 = await runAsset();
    const g2 = await runAsset();
    expect(assetNetCalls).toBe(1);
    expect(g1?.status).toBe(200);
    expect(g2?.status).toBe(200);
    expect(g2?.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(g2?.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');

    // 5. Verify offline-cache manager inspects and clears the exact same real SW bucket!
    expect(OFFLINE_CACHE_NAME).toBe(SW_IMMUTABLE_CACHE_NAME);
    const mgr = createOfflineCacheManager({ origin, caches, storage: null });
    const stats = await mgr.sync();
    expect(stats.entryCount).toBeGreaterThanOrEqual(1);

    // 6. Verify activate purge deletes old build & legacy buckets while keeping immutable & manifests!
    await caches.open(`${SW_BUILD_CACHE_PREFIX}stale000`);
    await caches.open('arcward-assets-v1');
    await caches.open(buildCacheNameFor('live111'));
    const purged = await purgeOldCaches(caches, 'live111');
    expect(purged.deleted).toContain(`${SW_BUILD_CACHE_PREFIX}stale000`);
    expect(purged.deleted).toContain('arcward-assets-v1');
    expect(await caches.has(SW_IMMUTABLE_CACHE_NAME)).toBe(true);
    expect(await caches.has(SW_MANIFEST_CACHE_NAME)).toBe(true);

    // 7. Clearing via offline-cache wipes both immutable and manifest SW caches.
    await mgr.clear();
    expect(await caches.has(SW_IMMUTABLE_CACHE_NAME)).toBe(false);
    expect(await caches.has(SW_MANIFEST_CACHE_NAME)).toBe(false);
  });
});
