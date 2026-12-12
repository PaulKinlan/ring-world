import { describe, expect, it, vi } from 'vitest';
import {
  attachFaunaModelsBridge,
  DEFAULT_FAUNA_MODELS_BASE_URL,
  FAUNA_MODELS_MANIFEST_VERSION,
  FAUNA_PLAN_ID,
  loadFaunaModelOverrides,
  MAX_FAUNA_MODEL_GLB_BYTES,
  parseFaunaModelsManifest,
  resolveSafeFaunaModelUrl,
  sanitizeFaunaModelsBaseUrl,
} from './fauna-models.ts';

function fakeResponse(opts: {
  ok: boolean;
  status?: number;
  json?: () => Promise<unknown>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  headers?: Record<string, string>;
  cancelSpy?: ReturnType<typeof vi.fn>;
}): Response {
  const cancel = opts.cancelSpy ?? vi.fn().mockResolvedValue(undefined);
  return {
    ok: opts.ok,
    status: opts.status ?? (opts.ok ? 200 : 404),
    body: { cancel } as unknown as ReadableStream<Uint8Array>,
    headers: {
      get: (k: string) => opts.headers?.[k.toLowerCase()] ?? null,
    } as unknown as Headers,
    json: opts.json ?? (async () => ({})),
    arrayBuffer: opts.arrayBuffer ?? (async () => new ArrayBuffer(0)),
  } as unknown as Response;
}

describe('sanitizeFaunaModelsBaseUrl + resolveSafeFaunaModelUrl', () => {
  it('sanitizes baseUrl and rejects traversal, protocols, and non-.glb files', () => {
    expect(sanitizeFaunaModelsBaseUrl()).toBe(DEFAULT_FAUNA_MODELS_BASE_URL);
    expect(sanitizeFaunaModelsBaseUrl('/custom/fauna')).toBe('/custom/fauna/');
    expect(sanitizeFaunaModelsBaseUrl('javascript:alert(1)')).toBe(DEFAULT_FAUNA_MODELS_BASE_URL);
    expect(sanitizeFaunaModelsBaseUrl('/assets/../etc/')).toBe(DEFAULT_FAUNA_MODELS_BASE_URL);

    expect(resolveSafeFaunaModelUrl('/assets/models/fauna', 'grazer/stag.1234abcd.glb')).toBe(
      '/assets/models/fauna/grazer/stag.1234abcd.glb',
    );
    expect(resolveSafeFaunaModelUrl('/assets/models/fauna/', '../secret.glb')).toBeNull();
    expect(resolveSafeFaunaModelUrl('/assets/models/fauna/', '/abs/model.glb')).toBeNull();
    expect(resolveSafeFaunaModelUrl('/assets/models/fauna/', 'https://evil.test/a.glb')).toBeNull();
    expect(resolveSafeFaunaModelUrl('/assets/models/fauna/', 'foo\\bar.glb')).toBeNull();
    expect(resolveSafeFaunaModelUrl('/assets/models/fauna/', 'grazer/stag.png')).toBeNull();
    expect(resolveSafeFaunaModelUrl('/assets/models/fauna/', 'grazer/stag.glb?x=1')).toBeNull();
  });
});

describe('parseFaunaModelsManifest', () => {
  it('accepts valid entries and silently filters invalid/oversized/inherited entries', () => {
    const inherited = Object.create({ version: 1, models: [] });
    expect(parseFaunaModelsManifest(inherited)).toBeNull();
    expect(parseFaunaModelsManifest({ version: 99, models: [] })).toBeNull();

    const parsed = parseFaunaModelsManifest({
      version: FAUNA_MODELS_MANIFEST_VERSION,
      models: [
        {
          id: 'grazer/meadow-stag',
          plan: 'grazer',
          speciesId: 0,
          file: 'grazer/meadow-stag.a1b2c3d4.glb',
          bytes: 4096,
          vertexCount: 512,
        },
        { id: 'BAD ID', plan: 'grazer', file: 'grazer/bad.glb' },
        { id: 'glider/x', plan: 'dragon', file: 'glider/x.glb' },
        { id: 'glider/trav', plan: 'glider', file: '../trav.glb' },
        {
          id: 'glider/huge',
          plan: 'glider',
          file: 'glider/huge.glb',
          bytes: MAX_FAUNA_MODEL_GLB_BYTES + 1,
        },
      ],
    });
    expect(parsed).toEqual({
      version: 1,
      models: [
        {
          id: 'grazer/meadow-stag',
          plan: 'grazer',
          speciesId: 0,
          file: 'grazer/meadow-stag.a1b2c3d4.glb',
          bytes: 4096,
          vertexCount: 512,
        },
      ],
    });
  });
});

describe('loadFaunaModelOverrides', () => {
  it('cancels body and returns empty array silently on 404 or empty manifest', async () => {
    const cancelSpy = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi.fn(async () => fakeResponse({ ok: false, status: 404, cancelSpy }));

    const res404 = await loadFaunaModelOverrides({ fetchImpl: fetchMock });
    expect(res404).toEqual([]);
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    const fetchEmpty = vi.fn(async () =>
      fakeResponse({
        ok: true,
        json: async () => ({ version: 1, models: [] }),
      }),
    );
    const resEmpty = await loadFaunaModelOverrides({ fetchImpl: fetchEmpty });
    expect(resEmpty).toEqual([]);
    expect(fetchEmpty).toHaveBeenCalledTimes(1);
    expect(fetchEmpty).toHaveBeenCalledWith('/assets/models/fauna/manifest.json', {
      signal: undefined,
    });
  });

  it('fetches declared .glb overrides lazily per plan, filters oversized files, and delivers ArrayBuffers', async () => {
    const stagBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0]).buffer;
    const oversizeCancel = vi.fn().mockResolvedValue(undefined);
    const onOverride = vi.fn();

    const fetchImpl = vi.fn(async (url: string) => {
      if (url === '/assets/models/fauna/manifest.json') {
        return fakeResponse({
          ok: true,
          json: async () => ({
            version: 1,
            models: [
              { id: 'grazer/stag', plan: 'grazer', file: 'grazer/stag.11111111.glb' },
              { id: 'grazer/dup', plan: 'grazer', file: 'grazer/dup.22222222.glb' },
              { id: 'glider/huge', plan: 'glider', file: 'glider/huge.33333333.glb' },
              { id: 'shoaler/ray', plan: 'shoaler', file: 'shoaler/ray.44444444.glb' },
            ],
          }),
        });
      }
      if (url.endsWith('stag.11111111.glb')) {
        return fakeResponse({
          ok: true,
          headers: { 'content-length': String(stagBytes.byteLength) },
          arrayBuffer: async () => stagBytes,
        });
      }
      if (url.endsWith('huge.33333333.glb')) {
        return fakeResponse({
          ok: true,
          headers: { 'content-length': String(MAX_FAUNA_MODEL_GLB_BYTES + 128) },
          cancelSpy: oversizeCancel,
        });
      }
      return fakeResponse({ ok: false, status: 404 });
    });

    const loaded = await loadFaunaModelOverrides({
      fetchImpl,
      plans: ['grazer', 'glider'],
      onOverride,
    });
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.plan).toBe('grazer');
    expect(loaded[0]?.planId).toBe(FAUNA_PLAN_ID.grazer);
    expect(loaded[0]?.bytes.byteLength).toBe(8);
    expect(oversizeCancel).toHaveBeenCalledTimes(1);
    expect(onOverride).toHaveBeenCalledTimes(1);
    // Excluded plan (`shoaler`) and duplicate plan (`grazer/dup`) were never fetched!
    expect(fetchImpl).not.toHaveBeenCalledWith(
      '/assets/models/fauna/grazer/dup.22222222.glb',
      expect.anything(),
    );
    expect(fetchImpl).not.toHaveBeenCalledWith(
      '/assets/models/fauna/shoaler/ray.44444444.glb',
      expect.anything(),
    );
  });
});

describe('attachFaunaModelsBridge', () => {
  it('stays completely inert at attach time (+0 B boot), dedupes ensureLoaded(), and aborts on stop()', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: { readonly signal?: AbortSignal }) => {
      if (url.endsWith('manifest.json')) {
        return fakeResponse({
          ok: true,
          json: async () => ({
            version: 1,
            models: [
              { id: 'construct/probe', plan: 'construct', file: 'construct/probe.abcdef12.glb' },
            ],
          }),
        });
      }
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    });

    const onOverride = vi.fn();
    const bridge = attachFaunaModelsBridge({ fetchImpl, onOverride });
    expect(bridge.started).toBe(false);
    expect(bridge.stopped).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();

    const p1 = bridge.ensureLoaded();
    const p2 = bridge.ensureLoaded();
    expect(bridge.started).toBe(true);
    expect(p1).toBe(p2);

    // Wait a tick for manifest fetch -> glb fetch in-flight, then stop() cancels cleanly.
    await new Promise((r) => setTimeout(r, 15));
    bridge.stop();
    expect(bridge.stopped).toBe(true);
    const out = await p1;
    expect(out).toEqual([]);
    expect(onOverride).not.toHaveBeenCalled();
  });
});
