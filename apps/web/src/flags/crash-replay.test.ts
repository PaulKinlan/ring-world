import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachCrashReplay, isDevOrPreviewHost } from '../crash-replay/boot.ts';
import crashReplayFlag from './crash-replay.ts';

function makeFakeApp(opts: { dev: boolean; telemetry: boolean }) {
  const sent: unknown[] = [];
  const listeners = new Map<string, Set<(msg: unknown) => void>>();
  let provider: (() => string | undefined) | null = null;
  let providerSetCalls = 0;

  const app = {
    dev: opts.dev,
    hub: {
      telemetry: opts.telemetry,
      setCrashReplayProvider(fn: (() => string | undefined) | null) {
        provider = fn;
        providerSetCalls++;
      },
    },
    sim: {
      send(msg: unknown) {
        sent.push(msg);
      },
      on(type: string, fn: (msg: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
        return () => {
          set?.delete(fn);
        };
      },
    },
  } as unknown as App;

  function emitFromSim(type: string, msg: unknown): void {
    for (const fn of listeners.get(type) ?? []) fn(msg);
  }

  return {
    app,
    sent,
    emitFromSim,
    getProvider: () => provider,
    getProviderSetCalls: () => providerSetCalls,
  };
}

describe('crash-replay feature flag (#181)', () => {
  it('allows collector attachment only on dev/localhost/*.workers.dev, never on production hosts', () => {
    expect(isDevOrPreviewHost('arcward.app', false)).toBe(false);
    expect(isDevOrPreviewHost('www.arcward.app', false)).toBe(false);
    expect(isDevOrPreviewHost(undefined, false)).toBe(false);
    expect(isDevOrPreviewHost('localhost', false)).toBe(true);
    expect(isDevOrPreviewHost('127.0.0.1', false)).toBe(true);
    expect(isDevOrPreviewHost('abc123-arcward.kinlan-test.workers.dev', false)).toBe(true);
    expect(isDevOrPreviewHost('arcward.app', true)).toBe(true);
    expect(crashReplayFlag.name).toBe('crash-replay');
  });

  it('registers hub provider in preview+telemetry, exports on demand, copies on Shift+Alt+R, and cleans up on stop()', async () => {
    const fake = makeFakeApp({ dev: false, telemetry: true });
    const target = new EventTarget();
    const copied: string[] = [];
    const ctrl = attachCrashReplay(fake.app, {
      hostname: 'preview-1.kinlan-test.workers.dev',
      target,
      refreshMs: 60_000,
      copyText: async (text) => {
        copied.push(text);
      },
    });

    expect(fake.getProvider()).not.toBeNull();
    expect(fake.getProvider()?.()).toBeUndefined();

    // Request snapshot via exportNow().
    const p = ctrl.exportNow();
    expect(fake.sent).toEqual([{ v: 1, type: 'exportCrashReplay', id: 1 }]);
    fake.emitFromSim('crashReplay', {
      v: 1,
      type: 'crashReplay',
      id: 1,
      encoded: 'QVJBUkFCQ0Q',
      byteLength: 10,
    });
    expect(await p).toBe('QVJBUkFCQ0Q');
    expect(ctrl.latest).toBe('QVJBUkFCQ0Q');
    expect(fake.getProvider()?.()).toBe('QVJBUkFCQ0Q');

    // Shift+Alt+R triggers export + clipboard copy.
    const ev = Object.assign(new Event('keydown'), {
      shiftKey: true,
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'KeyR',
      key: 'R',
    });
    target.dispatchEvent(ev);
    expect(fake.sent.length).toBe(2);
    fake.emitFromSim('crashReplay', {
      v: 1,
      type: 'crashReplay',
      id: 2,
      encoded: 'TkVXX1RSQUNF',
      byteLength: 12,
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(copied).toEqual(['TkVXX1RSQUNF']);

    ctrl.stop();
    expect(fake.getProvider()).toBeNull();
    expect(
      (globalThis as { __arcwardExportCrashReplay?: unknown }).__arcwardExportCrashReplay,
    ).toBeUndefined();
  });

  it('never registers a hub collector provider on production hosts or when telemetry is disabled', () => {
    const prod = makeFakeApp({ dev: false, telemetry: true });
    const prodCtrl = attachCrashReplay(prod.app, {
      hostname: 'arcward.app',
      target: new EventTarget(),
    });
    expect(prod.getProvider()).toBeNull();
    expect(prod.getProviderSetCalls()).toBe(0);
    prodCtrl.stop();

    const optedOut = makeFakeApp({ dev: true, telemetry: false });
    const outCtrl = attachCrashReplay(optedOut.app, {
      hostname: 'localhost',
      target: new EventTarget(),
    });
    expect(optedOut.getProvider()).toBeNull();
    expect(optedOut.getProviderSetCalls()).toBe(0);
    outCtrl.stop();
  });

  it('ignores Shift+Alt+R when defaultPrevented or dispatched from editable controls / open dialogs (#954)', () => {
    const fake = makeFakeApp({ dev: true, telemetry: false });
    const target = new EventTarget();
    const ctrl = attachCrashReplay(fake.app, {
      hostname: 'localhost',
      target,
      refreshMs: 60_000,
    });

    const prevented = Object.assign(new Event('keydown', { cancelable: true }), {
      shiftKey: true,
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'KeyR',
      key: 'R',
    });
    prevented.preventDefault();
    target.dispatchEvent(prevented);
    expect(fake.sent).toEqual([]);

    // Text input target ignores Shift+Alt+R (e.g., macOS Option+Shift+R diacritic/symbol typing).
    const fakeInputTarget = {
      isContentEditable: false,
      tagName: 'INPUT',
      type: 'text',
    };
    const inputEv = Object.assign(new Event('keydown'), {
      shiftKey: true,
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'KeyR',
      key: 'R',
    });
    Object.defineProperty(inputEv, 'target', { value: fakeInputTarget });
    target.dispatchEvent(inputEv);
    expect(fake.sent).toEqual([]);

    // Non-text button target still allows Shift+Alt+R cleanly.
    const fakeButtonTarget = {
      isContentEditable: false,
      tagName: 'BUTTON',
      type: 'button',
    };
    const btnEv = Object.assign(new Event('keydown'), {
      shiftKey: true,
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'KeyR',
      key: 'R',
    });
    Object.defineProperty(btnEv, 'target', { value: fakeButtonTarget });
    target.dispatchEvent(btnEv);
    expect(fake.sent).toEqual([{ v: 1, type: 'exportCrashReplay', id: 1 }]);
    ctrl.stop();
  });
});
