// The page boots with the stand-in workers, in the isolated and the copy-fallback modes.
// vitest.config.ts runs this cross-origin isolated; vitest.copy.config.ts runs it again
// without isolation.
import { type ObsRecord, PROTOCOL_VERSION } from '@arcward/core';
import { setTelemetry } from '@arcward/obs';
import { NoWebGpuError, Renderer } from '@arcward/render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type App,
  type AppOptions,
  defaultWorkers,
  NO_WEBGPU_MESSAGE,
  startApp,
  type WorkerFactory,
} from './app.ts';
import { attachFourTierQuality } from './four-tier-quality/boot.ts';
import { TRIAL_WINDOWS } from './four-tier-quality/runtime.ts';
import { applyLowTierDesktopGovernor } from './mobile/quality/apply-tier.ts';
import { browserTierEnv } from './mobile/quality/configure.ts';
import { browserOfferEnv, configureOffer } from './perf-offer/configure.ts';
import { OFFER_STORAGE_KEY, saveOfferMemory } from './perf-offer/memory.ts';

interface Env {
  canvas: HTMLCanvasElement;
  message: HTMLElement;
  urls: string[];
  history: Pick<History, 'replaceState' | 'state'>;
  sent: {
    kind: string;
    msg: {
      type: string;
      flags?: string[];
      quality?: string;
      preset?: string;
      dpr?: number;
      width?: number;
      height?: number;
    };
  }[];
  workers: WorkerFactory;
}

let app: App | undefined;
afterEach(async () => {
  await app?.stopAsync?.();
  app?.stop();
  app = undefined;
  document.body.replaceChildren();
});

function makeProtocolWorkers(): WorkerFactory {
  return (kind) => {
    const target = new EventTarget();
    const w = {
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
      postMessage(data: unknown) {
        const m = data as { type?: string };
        if (m.type === 'init' && (kind === 'render' || kind === 'sim')) {
          queueMicrotask(() => {
            target.dispatchEvent(
              new MessageEvent('message', {
                data: {
                  v: PROTOCOL_VERSION,
                  type: 'ready',
                  adapter: { vendor: 'test', description: 'stub' },
                },
              }),
            );
          });
        }
        if (m.type === 'setRing' && kind === 'render') {
          queueMicrotask(() => {
            target.dispatchEvent(
              new MessageEvent('message', { data: { v: PROTOCOL_VERSION, type: 'firstFrame' } }),
            );
          });
        }
      },
      terminate() {},
    };
    return w as unknown as Worker;
  };
}

function env(baseFactory: WorkerFactory = defaultWorkers): Env {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width: 320px; height: 200px';
  const message = document.createElement('div');
  message.hidden = true;
  document.body.append(canvas, message);
  const urls: string[] = [];
  const sent: Env['sent'] = [];
  const workers: WorkerFactory = (kind, index) => {
    const w = baseFactory(kind, index);
    const post = w.postMessage.bind(w) as (m: unknown, t?: Transferable[]) => void;
    w.postMessage = ((m: unknown, t?: Transferable[]) => {
      sent.push({
        kind: kind === 'worldgen' ? `gen${index}` : kind,
        msg: m as Env['sent'][0]['msg'],
      });
      post(m, t);
    }) as Worker['postMessage'];
    return w;
  };
  return {
    canvas,
    message,
    urls,
    sent,
    workers,
    history: {
      state: null,
      replaceState: (_s: unknown, _u: string, url?: string | URL | null) => {
        urls.push(String(url));
      },
    },
  };
}

async function until<T>(f: () => T | undefined, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 2));
  }
}

function boot(
  e: Env,
  path: string,
  search: string,
  extra: Partial<Parameters<typeof startApp>[0]> = {},
): App {
  app = startApp({
    canvas: e.canvas,
    message: e.message,
    location: { pathname: path, search, hash: '' },
    history: e.history,
    workers: e.workers,
    telemetry: false,
    dev: false,
    genWorkers: 2,
    urlSyncMs: 20,
    reload: null,
    ...extra,
  });
  return app;
}

describe('startApp', () => {
  it('sizes the viewport game canvas before transfer without a synchronous layout read', () => {
    const e = env(makeProtocolWorkers());
    e.canvas.id = 'game';
    e.canvas.style.cssText = 'width: 100vw; height: 100vh';
    let reads = 0;
    const rect = e.canvas.getBoundingClientRect.bind(e.canvas);
    e.canvas.getBoundingClientRect = () => {
      reads++;
      return rect();
    };
    const a = boot(e, '/r/amber-hollow', '?q=low', { dpr: 3, hasWebGPU: true });
    expect(reads).toBe(0);
    expect(a.backingSize).toMatchObject({
      width: Math.round(innerWidth * 1.5),
      height: Math.round(innerHeight * 1.5),
      dpr: 1.5,
    });
    expect(e.canvas.width).toBe(a.backingSize.width);
    expect(e.canvas.height).toBe(a.backingSize.height);
  });

  it('keeps the Glasshouse cylinder preset through boot and quality changes', async () => {
    const e = env();
    const a = boot(
      e,
      '/r/glasshouse',
      '?flags=oneill-cylinder,cylinder-light-sources&cylinder=banded-cylinder&t=0.5',
    );
    expect(await a.started).toBe(true);
    const synced =
      '/r/glasshouse?t=0.5&flags=cylinder-light-sources,oneill-cylinder&cylinder=banded-cylinder';
    expect(e.urls[0]).toBe(synced);
    a.setQuality('low');
    expect(e.urls.at(-1)).toBe(`${synced}&q=low`);
  });

  for (const sharedMemory of [true, false]) {
    it(`boots, draws a first frame and keeps the address bar on the view (sharedMemory option ${sharedMemory})`, async () => {
      const e = env();
      const a = boot(e, '/r/amber-hollow', '?t=0.25&flags=debug-grid', {
        sharedMemory,
        quality: 'low',
      });
      expect(await a.started).toBe(true);
      expect(a.shared).toBe(crossOriginIsolated && sharedMemory);
      // Step 3: the canonical address is written back at once.
      expect(e.urls[0]).toBe('/r/amber-hollow?t=0.25&flags=debug-grid');
      // No boot warning. Headless Chromium in CI can lose its GPU device while the start
      // view is searched ("A valid external Instance reference no longer exists", see
      // canPresent in @arcward/render), which shows a renderer fatal; that is not a boot message.
      if (!e.message.hidden) expect(e.message.textContent).toMatch(/^The renderer stopped:/);
      // Every worker got the flags in init; render got the canvas.
      const inits = e.sent.filter((s) => s.msg.type === 'init');
      expect(inits.map((s) => s.kind).sort()).toEqual(['gen0', 'gen1', 'render', 'sim']);
      for (const s of inits) expect(s.msg.flags).toEqual(['debug-grid']);
      // Step 7: render reports its first frame.
      const ms = await a.firstFrame;
      expect(ms).toBeGreaterThan(0);
      // URL sync: sim's view moves the address to a sector and position.
      const synced = await until(() =>
        e.urls.find((u) => /^\/r\/amber-hollow\/[a-z]+-[a-z]+\//.test(u)),
      );
      expect(synced).toContain('t=0.25');
      expect(synced).toContain('flags=debug-grid');
    });
  }

  it('shows an error for a bad address and falls back to a random ring', async () => {
    const e = env(makeProtocolWorkers());
    let n = 0;
    const a = boot(e, '/r/amber-hollow/not-a-sector', '', {
      random: () => (n++ * 0.37) % 1,
      genWorkers: 1,
      quality: 'low',
    });
    expect(e.message.hidden).toBe(false);
    expect(e.message.dataset.kind).toBe('warning');
    expect(e.message.textContent).toContain('unknown sector');
    expect(await a.started).toBe(true);
    // Same headless GPU-loss allowance as the first boot test in this file: only a fatal
    // renderer drop may replace the synchronous step-3 address warning while awaiting startup.
    if (e.message.dataset.kind !== 'warning') {
      expect(e.message.textContent).toMatch(/^The renderer stopped:/);
    }
    expect(e.urls[0]).toMatch(/^\/r\/[a-z-]+\?class=small&terrainVersion=2$/);
    expect(e.urls[0]).not.toBe('/r/amber-hollow');
    expect(a.spec?.name).toBe(a.address.ring);
    expect(a.spec?.terrainVersion).toBe(2);
  });

  it('opens / on a random small ring without an error', async () => {
    const e = env(makeProtocolWorkers());
    const a = boot(e, '/', '', { genWorkers: 1, quality: 'low' });
    expect(e.message.hidden).toBe(true);
    expect(await a.started).toBe(true);
    if (!e.message.hidden) expect(e.message.textContent).toMatch(/^The renderer stopped:/);
    expect(e.urls[0]).toMatch(/^\/r\/[a-z-]+\?class=small&terrainVersion=2$/);
    expect(a.spec?.terrainVersion).toBe(2);
  });

  it('reloads once when ?telemetry= changes the stored setting, and drops it from the link', async () => {
    const e = env(makeProtocolWorkers());
    let reloads = 0;
    try {
      // Sibling browser tests share the localhost cookie jar and call setTelemetry(false);
      // reset explicitly right before boot so the transition to ?telemetry=off is deterministic (#629).
      setTelemetry(true);
      const a = boot(e, '/r/amber-hollow', '?telemetry=off', {
        reload: () => reloads++,
        genWorkers: 1,
        hasWebGPU: true,
      });
      expect(reloads).toBe(1);
      expect(document.cookie).toContain('arcward_telemetry=off');
      expect(e.urls[0]).toBe('/r/amber-hollow');
      expect(await a.started).toBe(true);
      a.stop();
      // Already stored: no second reload.
      const e2 = env(makeProtocolWorkers());
      const a2 = boot(e2, '/r/amber-hollow', '?telemetry=off', {
        reload: () => reloads++,
        genWorkers: 1,
        hasWebGPU: true,
      });
      expect(reloads).toBe(1);
      a2.stop();
    } finally {
      setTelemetry(true);
    }
  });

  it('says clearly when WebGPU is missing, and starts no workers', async () => {
    const e = env();
    const a = boot(e, '/r/amber-hollow', '', { hasWebGPU: false });
    expect(await a.started).toBe(false);
    expect(e.message.hidden).toBe(false);
    expect(e.message.dataset.kind).toBe('error');
    expect(e.message.textContent).toBe(NO_WEBGPU_MESSAGE);
    expect(e.sent).toEqual([]);
  });

  it('honours ?q=low, caps DPR without double-scaling in Renderer.resize, and switches tiers via setQuality', async () => {
    const e = env(makeProtocolWorkers());
    const a = boot(e, '/r/amber-hollow', '?t=0.25&q=low', {
      dpr: 3,
      genWorkers: 1,
      hasWebGPU: true,
    });
    expect(await a.started).toBe(true);
    expect(a.quality).toBe('low');
    expect(e.urls[0]).toBe('/r/amber-hollow?t=0.25&q=low');

    const renderInit = e.sent.find((s) => s.kind === 'render' && s.msg.type === 'init');
    expect(renderInit?.msg.quality).toBe('low');
    expect(renderInit?.msg.dpr).toBe(1.5);

    const firstResize = await until(() =>
      e.sent.find((s) => s.kind === 'render' && s.msg.type === 'resize'),
    );
    expect(firstResize.msg.dpr).toBe(1.5);
    expect(firstResize.msg.width).toBe(320);
    expect(firstResize.msg.height).toBe(200);

    // Switching to high updates render quality, URL ?q=, and re-emits capped 2x resize.
    a.setQuality('high');
    expect(a.quality).toBe('high');
    expect(e.urls.at(-1)).toContain('q=high');
    const setQ = e.sent.find((s) => s.kind === 'render' && s.msg.type === 'setQuality');
    expect(setQ?.msg.quality).toBe('high');
    const highResize = [...e.sent]
      .reverse()
      .find((s) => s.kind === 'render' && s.msg.type === 'resize');
    expect(highResize?.msg.dpr).toBe(2);
    expect(highResize?.msg.width).toBe(320);
    expect(highResize?.msg.height).toBe(200);

    // Stop the page's render worker before probing a standalone Renderer so two WebGPU
    // devices do not contend in the same tab, and allow CI SwiftShader adapter loss (#540).
    a.stop();

    const probe = new OffscreenCanvas(1, 1);
    const renderer = new Renderer({
      canvas: probe,
      flags: new Set(),
      quality: 'low',
      view: null,
      input: null,
    });
    try {
      await renderer.start();
      renderer.resize(
        firstResize.msg.width as number,
        firstResize.msg.height as number,
        firstResize.msg.dpr as number,
      );
      expect(probe.width).toBe(480);
      expect(probe.height).toBe(300);

      renderer.resize(
        highResize?.msg.width as number,
        highResize?.msg.height as number,
        highResize?.msg.dpr as number,
      );
      expect(probe.width).toBe(640);
      expect(probe.height).toBe(400);
    } catch (err) {
      if (!(err instanceof NoWebGpuError)) throw err;
      console.warn('Renderer.resize probe skipped: no WebGPU adapter');
    } finally {
      renderer.destroy();
    }
  });

  it('boots the render worker at learned Low size without pinning automatic changes in the URL', async () => {
    const key = 'arcward.quality-learned.v1';
    const manual = 'arcward.quality-preset.v1';
    const old = [key, manual].map((k) => localStorage.getItem(k));
    try {
      localStorage.removeItem(manual);
      localStorage.setItem(key, JSON.stringify({ preset: 'low', dpr: 0.8, at: Date.now() }));
      const e = env(makeProtocolWorkers());
      const a = boot(e, '/r/amber-hollow', '', {
        enableSmartQualityDefault: true,
        hasWebGPU: true,
      });
      expect(await a.started).toBe(true);
      expect(e.sent.find((s) => s.kind === 'render' && s.msg.type === 'init')?.msg).toMatchObject({
        preset: 'low',
        dpr: 0.8,
      });
      a.setQualityPreset?.('medium', { persist: false });
      expect(e.urls.at(-1)).toBe('/r/amber-hollow');
      expect(a.learnedDpr).toBeUndefined();
      expect(a.backingSize.automatic).toBe(true);
      expect(localStorage.getItem(manual)).toBeNull();
      // Picking the level already showing is still a choice.
      a.setQualityPreset?.('medium');
      expect(localStorage.getItem(manual)).toBe('medium');
    } finally {
      [key, manual].forEach((k, i) => {
        const previous = old[i];
        if (previous == null) localStorage.removeItem(k);
        else localStorage.setItem(k, previous);
      });
    }
  });

  it.each([
    'downshift',
    'legacy',
    'choice',
    'learned',
    'both',
    'accepted',
    'acceptedHint',
    'legacyHint',
  ])(
    'keeps the governed Low DPR through AMD detection and any Medium retry (%s)',
    async (source) => {
      const e = env(makeProtocolWorkers());
      const opts: AppOptions = {
        ...e,
        location: { pathname: '/r/amber-hollow', search: '', hash: '' },
        enableSmartQualityDefault: true,
        hasWebGPU: true,
        telemetry: false,
        genWorkers: 1,
      };
      const manual = 'arcward.quality-preset.v1';
      const learned = 'arcward.quality-learned.v1';
      const keys = [manual, learned, OFFER_STORAGE_KEY];
      const previous = keys.map((key) => localStorage.getItem(key));
      localStorage.removeItem(OFFER_STORAGE_KEY);
      localStorage.removeItem(manual);
      localStorage.removeItem(learned);
      let now = 0;
      try {
        const hasHint = source === 'learned' || source === 'both' || source.endsWith('Hint');
        if (source.startsWith('accepted')) localStorage.setItem(manual, 'low');
        if (hasHint)
          localStorage.setItem(
            learned,
            JSON.stringify({ preset: 'low', dpr: 0.8, at: Date.now() }),
          );
        if (source !== 'downshift' && source !== 'learned') {
          saveOfferMemory(localStorage, 'low', source.startsWith('legacy') ? 1000 : Date.now());
        }
        configureOffer(opts, browserOfferEnv(''));
        const a = startApp(opts);
        app = a;
        expect(await a.started).toBe(true);
        if (source === 'downshift') a.setQualityPreset?.('medium', { persist: false });
        const sinks = vi.spyOn(a.hub, 'addSink');
        const quality = attachFourTierQuality(a, {
          probeAdapter: async () => (source === 'downshift' ? null : { vendor: 'amd' }),
        });
        const stop = applyLowTierDesktopGovernor(a, opts, {
          ...browserTierEnv('', new Set(), opts),
          now: () => now,
        });
        const emit = (record: ObsRecord) => {
          for (const [sink] of sinks.mock.calls) sink.write([record], a.hub.ctx);
        };
        const overload = (tier: string, budgetMs: number) => {
          now += 1200;
          emit({
            k: 'event',
            th: 'render',
            n: 'render.tier-heavy',
            t: now,
            d: { tier, scale: 0.6, gpuMs: 24, statMs: 24, budgetMs, usesGpuTime: true, streak: 2 },
          });
        };
        const sizes = () =>
          e.sent
            .filter((s) => s.kind === 'render' && s.msg.type === 'resize')
            .map((s) => s.msg.dpr);
        try {
          await Promise.resolve();
          if (source === 'downshift') overload('medium', 10);
          else {
            expect(
              e.sent.find((s) => s.kind === 'render' && s.msg.type === 'init')?.msg,
            ).toMatchObject({
              preset: 'low',
              dpr: hasHint ? 0.8 : Math.min(devicePixelRatio, 1.5),
            });
            expect(e.sent.filter((s) => s.msg.type === 'setQuality')).toEqual([]);
          }
          if (!hasHint) {
            overload('low', 8);
            expect(sizes().at(-1)).toBe(0.8);
          }
          expect(a.backingSize.dpr).toBe(0.8);
          for (let i = 0; i < TRIAL_WINDOWS; i++) {
            now += 5000;
            emit({
              k: 'hist',
              th: 'render',
              n: 'render.interval',
              t: now,
              count: 300,
              p50: 16.7,
              p95: 16.7,
              p99: 16.7,
              max: 16.7,
            });
          }
          if (source === 'choice' || source === 'accepted' || hasHint) {
            expect(a.qualityPreset).toBe('low');
            expect(JSON.parse(localStorage.getItem(learned) ?? 'null')).toMatchObject({
              preset: 'low',
              dpr: 0.8,
            });
            return;
          }
          expect(a.qualityPreset).toBe('medium');
          expect(sizes().at(-1)).toBe(Math.min(devicePixelRatio, 1.5));
          const before = sizes().length;
          overload('medium', 10);
          expect(a.qualityPreset).toBe('low');
          expect(sizes().slice(before)).toEqual([0.8]);
          expect(JSON.parse(localStorage.getItem(learned) ?? 'null')).toMatchObject({
            preset: 'low',
            dpr: 0.8,
          });
          expect(a.backingSize.dpr).toBe(0.8);
        } finally {
          stop?.();
          quality.stop();
          sinks.mockRestore();
        }
      } finally {
        keys.forEach((key, i) => {
          const value = previous[i];
          if (value == null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        });
      }
    },
  );

  it('reports the governor resize and the restored backing size on a Medium retry', async () => {
    const e = env(makeProtocolWorkers());
    const opts = {
      canvas: e.canvas,
      message: e.message,
      workers: e.workers,
      history: e.history,
      location: { pathname: '/r/amber-hollow', search: '?q=low', hash: '' },
      hasWebGPU: true,
      telemetry: false,
      dpr: 2,
    };
    const a = startApp(opts);
    app = a;
    expect(await a.started).toBe(true);
    const lastResize = () =>
      e.sent.findLast((s) => s.kind === 'render' && s.msg.type === 'resize')?.msg;
    await until(lastResize);
    // Feed only the floor report; no unrelated telemetry during the retry.
    const add = vi.spyOn(a.hub, 'addSink').mockImplementation(() => {});
    const stop = applyLowTierDesktopGovernor(a, opts, {
      ...browserTierEnv('?q=low', new Set(), opts),
      dpr: () => 2,
    });
    const reports: number[] = [];
    a.onQualityChange((size) => reports.push(size.dpr));
    try {
      add.mock.calls[0]?.[0].write(
        [
          {
            k: 'event',
            n: 'render.tier-heavy',
            th: 'render',
            t: 1000,
            d: {
              tier: 'low',
              scale: 0.6,
              gpuMs: 21.9,
              statMs: 21.9,
              budgetMs: 8,
              usesGpuTime: true,
              streak: 2,
            },
          },
        ],
        {} as never,
      );
      expect(lastResize()).toMatchObject({ width: 320, height: 200, dpr: 0.8 });
      const low = a.backingSize;
      a.setQualityPreset?.('medium', { persist: false });
      expect(lastResize()).toMatchObject({ width: 320, height: 200, dpr: 1.5 });
      expect(a.backingSize).toMatchObject({
        preset: 'medium',
        width: 480,
        height: 300,
        dpr: 1.5,
        automatic: true,
      });
      expect(low).toMatchObject({ preset: 'low', width: 256, height: 160, dpr: 0.8 });
      expect(reports).toEqual([0.8, 1.5]);
    } finally {
      stop?.();
      add.mockRestore();
    }
  });

  it.each(['low', 'high'] as const)(
    'records an explicit %s even when unchanged and storage rejects writes',
    async (preset) => {
      const a = boot(env(makeProtocolWorkers()), '/r/amber-hollow', '', {
        preset: 'medium',
        enableSmartQualityDefault: true,
        hasWebGPU: true,
      });
      expect(await a.started).toBe(true);
      a.setQualityPreset?.(preset, { persist: false });
      expect(a.playerPickedQuality).toBe(false);
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Storage blocked', 'SecurityError');
      });
      try {
        a.setQualityPreset?.(preset);
        expect(write).toHaveBeenCalledWith('arcward.quality-preset.v1', preset);
        expect(a.playerPickedQuality).toBe(true);
      } finally {
        write.mockRestore();
      }
    },
  );

  it('leaves a size sent by a quality listener as the last one the renderer gets', async () => {
    const e = env(makeProtocolWorkers());
    const a = boot(e, '/r/amber-hollow', '?q=low', { dpr: 0.8, genWorkers: 1, hasWebGPU: true });
    expect(await a.started).toBe(true);
    const sizes = () => e.sent.filter((s) => s.kind === 'render' && s.msg.type === 'resize');
    await until(() => sizes()[0]);
    a.onQualityChange(() =>
      a.render?.send({ v: 1, type: 'resize', width: 320, height: 200, dpr: 1.5 }),
    );
    a.setQualityPreset?.('medium');
    expect(sizes().at(-1)?.msg.dpr).toBe(1.5);
  });

  it('defaults to high quality, drops invalid ?q=, and persists ?q=low when setQuality switches from default', async () => {
    const e = env(makeProtocolWorkers());
    const a = boot(e, '/r/amber-hollow', '?q=invalid', {
      dpr: 3,
      genWorkers: 1,
      hasWebGPU: true,
    });
    expect(await a.started).toBe(true);
    expect(a.quality).toBe('high');
    expect(e.urls[0]).toBe('/r/amber-hollow');
    const renderInit = e.sent.find((s) => s.kind === 'render' && s.msg.type === 'init');
    expect(renderInit?.msg.quality).toBe('high');
    expect(renderInit?.msg.dpr).toBe(2);

    // Switching from default (no ?q= in URL) still records ?q=low in the URL and notifies listeners (#300).
    const seen: { quality: string; width: number; height: number; dpr: number }[] = [];
    const unsub = a.onQualityChange((info) => seen.push(info));
    a.setQuality('low');
    expect(a.quality).toBe('low');
    expect(a.backingSize.quality).toBe('low');
    expect(a.backingSize.dpr).toBe(1.5);
    expect(seen.at(-1)?.quality).toBe('low');
    expect(e.urls.at(-1)).toBe('/r/amber-hollow?q=low');
    const lowResize = [...e.sent]
      .reverse()
      .find((s) => s.kind === 'render' && s.msg.type === 'resize');
    expect(lowResize?.msg.dpr).toBe(1.5);

    // Switching back to the initial default tier keeps clean URLs free of redundant ?q=high (#300).
    a.setQuality('high');
    expect(a.quality).toBe('high');
    expect(a.backingSize.dpr).toBe(2);
    expect(e.urls.at(-1)).toBe('/r/amber-hollow');
    unsub();
  });

  it('supports explicit ?q=medium and ?q=ultra presets and setQualityPreset switches (#4603)', async () => {
    const e = env(makeProtocolWorkers());
    const a = boot(e, '/r/amber-hollow', '?q=medium', {
      dpr: 3,
      genWorkers: 1,
      hasWebGPU: true,
    });
    expect(await a.started).toBe(true);
    expect(a.quality).toBe('low');
    expect(a.qualityPreset).toBe('medium');
    expect(e.urls[0]).toBe('/r/amber-hollow?q=medium');
    const renderInit = e.sent.find((s) => s.kind === 'render' && s.msg.type === 'init');
    expect(renderInit?.msg.quality).toBe('low');
    expect(renderInit?.msg.preset).toBe('medium');
    expect(renderInit?.msg.dpr).toBe(1.5);

    expect(a.setQualityPreset).toBeTypeOf('function');
    a.setQualityPreset?.('ultra');
    expect(a.quality).toBe('high');
    expect(a.qualityPreset).toBe('ultra');
    expect(a.backingSize.dpr).toBe(2);
    expect(e.urls.at(-1)).toBe('/r/amber-hollow?q=ultra');
  });
});
