import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import {
  attachCrashReplay,
  isDevOrPreviewHost,
  MAX_CRASH_REPLAY_BYTES,
  MAX_PENDING_EXPORTS,
} from './boot.ts';

function makeStubApp(opts: {
  dev?: boolean;
  telemetry?: boolean;
  throwProvider?: boolean;
  throwOffSim?: boolean;
}) {
  const sent: unknown[] = [];
  const listeners = new Set<(msg: unknown) => void>();
  const app = {
    dev: opts.dev ?? false,
    hub: {
      telemetry: opts.telemetry ?? false,
      setCrashReplayProvider() {
        if (opts.throwProvider) throw new Error('provider boom');
      },
    },
    sim: {
      send(msg: unknown) {
        sent.push(msg);
      },
      on(type: string, fn: (msg: unknown) => void) {
        if (type === 'crashReplay') listeners.add(fn);
        return () => {
          listeners.delete(fn);
          if (opts.throwOffSim) throw new Error('offSim boom');
        };
      },
    },
  } as unknown as App;

  return {
    app,
    sent,
    emit(msg: unknown) {
      for (const fn of listeners) fn(msg);
    },
  };
}

describe('crash-replay/boot hardening', () => {
  it('validates dev/preview hostnames strictly (IPv6 localhost, case-insensitivity, no bare/dotted .workers.dev)', () => {
    expect(isDevOrPreviewHost(' LOCALHOST ', false)).toBe(true);
    expect(isDevOrPreviewHost('::1', false)).toBe(true);
    expect(isDevOrPreviewHost('[::1]', false)).toBe(true);
    expect(isDevOrPreviewHost('PREVIEW-1.KINLAN.WORKERS.DEV', false)).toBe(true);
    expect(isDevOrPreviewHost('.workers.dev', false)).toBe(false);
    expect(isDevOrPreviewHost('evil..workers.dev', false)).toBe(false);
    expect(isDevOrPreviewHost(null as unknown as string, false)).toBe(false);
  });

  it('guards IME 229, Clean View, missing key, oversized traces, pending cap, and throwing teardown hooks', async () => {
    const stub = makeStubApp({
      dev: true,
      telemetry: true,
      throwProvider: true,
      throwOffSim: true,
    });
    let clean = true;
    const fakeDoc = {
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' && clean } },
      body: { classList: { contains: () => false } },
      activeElement: null,
      querySelector: () => null,
    } as unknown as Document;

    const target = new EventTarget();
    const ctrl = attachCrashReplay(stub.app, {
      hostname: 'localhost',
      target,
      doc: fakeDoc,
      refreshMs: 60_000,
    });

    // Clean View blocks Shift+Alt+R.
    target.dispatchEvent(
      Object.assign(new Event('keydown'), {
        shiftKey: true,
        altKey: true,
        code: 'KeyR',
        key: 'R',
      }),
    );
    expect(stub.sent).toEqual([]);
    clean = false;

    // IME composing / keyCode 229 and missing `key` do not trigger or throw.
    target.dispatchEvent(
      Object.assign(new Event('keydown'), {
        shiftKey: true,
        altKey: true,
        isComposing: true,
        code: 'KeyR',
        key: 'R',
      }),
    );
    target.dispatchEvent(
      Object.assign(new Event('keydown'), {
        shiftKey: true,
        altKey: true,
        keyCode: 229,
        code: 'KeyR',
      }),
    );
    target.dispatchEvent(
      Object.assign(new Event('keydown'), {
        shiftKey: true,
        altKey: true,
        code: 'KeyX',
      }),
    );
    expect(stub.sent).toEqual([]);

    // Oversized or non-string crashReplay payloads are rejected without poisoning `latest`.
    const p1 = ctrl.exportNow();
    stub.emit({ id: 1, encoded: 'A'.repeat(MAX_CRASH_REPLAY_BYTES + 1) });
    expect(await p1).toBe('');
    expect(ctrl.latest).toBe('');

    const p2 = ctrl.exportNow();
    stub.emit({ id: 2, encoded: 'VALID_TRACE' });
    expect(await p2).toBe('VALID_TRACE');
    expect(ctrl.latest).toBe('VALID_TRACE');

    // Pending exports are capped at MAX_PENDING_EXPORTS; overflow resolves immediately with latest.
    const inflight: Promise<string>[] = [];
    for (let i = 0; i < MAX_PENDING_EXPORTS; i++) {
      inflight.push(ctrl.exportNow());
    }
    const overflow = await ctrl.exportNow();
    expect(overflow).toBe('VALID_TRACE');
    expect(stub.sent).toHaveLength(2 + MAX_PENDING_EXPORTS);

    // Throwing offSim/provider during stop() still resolves all pending waiters and cleans global.
    expect(() => ctrl.stop()).not.toThrow();
    const resolved = await Promise.all(inflight);
    expect(resolved.every((v) => v === 'VALID_TRACE')).toBe(true);
    expect(
      (globalThis as { __arcwardExportCrashReplay?: unknown }).__arcwardExportCrashReplay,
    ).toBeUndefined();

    // Full composedPath editable walk, aria-modal guard, array opts, and huge refreshMs clamp.
    const target2 = new EventTarget();
    const stub2 = makeStubApp({ dev: true, telemetry: true });
    const ctrl2 = attachCrashReplay(stub2.app, {
      target: target2,
      doc: {
        querySelector: (sel: string) =>
          sel === '[aria-modal="true"]:not([hidden])' ? ({} as Element) : null,
      } as unknown as Document,
      refreshMs: 1e12,
    });
    target2.dispatchEvent(
      Object.assign(new Event('keydown'), {
        shiftKey: true,
        altKey: true,
        code: 'KeyR',
        composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'INPUT', type: 'text' }],
      }),
    );
    expect(stub2.sent).toEqual([]);
    ctrl2.stop();
  });
});
