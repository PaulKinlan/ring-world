// Unit tests for quiet offline model manifest fallback (`apps/web/src/models/boot.ts`, #5377 Phase A.4).
import { obs } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachModels } from './boot.ts';

function makeMinimalApp() {
  const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
  return {
    spec,
    address: { ring: 'amber-hollow', overrides: { ringClass: 'small' }, flags: ['models'] },
    sim: undefined,
    readLiveView: () => null,
    readCurrentView: () => null,
    onRingChange: () => () => {},
  } as unknown as Pick<
    App,
    'spec' | 'sim' | 'address' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
  >;
}

describe('models/boot offline manifest fallback (#5377 Phase A.4)', () => {
  const originalFetch = globalThis.fetch;
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
    if (navDesc) {
      Object.defineProperty(globalThis, 'navigator', navDesc);
    }
  });

  it('records obs.count("asset.manifest.offline") instead of obs.error when navigator.onLine is false', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false },
    });
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    const countSpy = vi.spyOn(obs, 'count').mockImplementation(() => {});
    const errorSpy = vi.spyOn(obs, 'error').mockImplementation(() => {});

    const ctrl = attachModels(makeMinimalApp(), { useWorker: false });
    await ctrl.ready;

    expect(countSpy).toHaveBeenCalledWith('asset.manifest.offline', 1);
    expect(errorSpy).not.toHaveBeenCalled();
    expect(ctrl.getStats().manifestModels).toBe(0);
    ctrl.stop();
  });

  it('degrades TypeError network failures quietly while keeping non-offline errors on obs.error', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true },
    });
    const countSpy = vi.spyOn(obs, 'count').mockImplementation(() => {});
    const errorSpy = vi.spyOn(obs, 'error').mockImplementation(() => {});

    // Network TypeError -> offline counter, zero obs.error.
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('NetworkError when attempting to fetch resource');
    }) as unknown as typeof fetch;
    const ctrlNet = attachModels(makeMinimalApp(), { useWorker: false });
    await ctrlNet.ready;
    expect(countSpy).toHaveBeenCalledWith('asset.manifest.offline', 1);
    expect(errorSpy).not.toHaveBeenCalled();
    ctrlNet.stop();

    // Non-TypeError application failure -> reported via obs.error as before.
    const ctrlRealErr = attachModels(makeMinimalApp(), {
      useWorker: false,
      fetchManifest: async () => {
        throw new SyntaxError('unexpected token');
      },
    });
    await ctrlRealErr.ready;
    expect(errorSpy).toHaveBeenCalledTimes(1);
    ctrlRealErr.stop();
  });
});
