import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, WorkerKind } from '../app.ts';
import { ECOLOGY_PORT_FLAG, isEcologyPortMessage } from '../ecology/render-bridge.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import ecologyFlag, { ECOLOGY_FLAG } from './ecology.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeApp(spec = ringSpecFromName('amber-arc').spec): App {
  return {
    spec,
    flags: [ECOLOGY_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
    }),
  } as unknown as App;
}

describe('flags/ecology (#1261)', () => {
  it('registers the canonical ecology feature flag metadata', () => {
    expect(ecologyFlag.name).toBe('ecology');
    expect(ecologyFlag.task).toBe('worldgen-ecology-grid');
    expect(ecologyFlag.turnsOn).toMatch(/ecology/i);
  });

  it('is a no-op when app.spec is missing', () => {
    const cleanup = ecologyFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });

  it('lazy-loads boot controller and stops cleanly on teardown (even before import resolves)', async () => {
    const cleanupImmediate = ecologyFlag.apply?.(fakeApp());
    expect(typeof cleanupImmediate).toBe('function');
    // Immediate teardown before dynamic import resolves must not throw or leak.
    cleanupImmediate?.();

    const cleanup = ecologyFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await import('../ecology/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    cleanup?.();
    cleanup?.();
  });

  it('transfers a private render MessagePort in configure() only to render workers and cleans up safely', async () => {
    const renderMsgs: unknown[] = [];
    const simMsgs: unknown[] = [];
    const makeWorker = (kind: WorkerKind) =>
      ({
        postMessage(msg: unknown) {
          if (kind === 'render') renderMsgs.push(msg);
          if (kind === 'sim') simMsgs.push(msg);
        },
      }) as unknown as Worker;

    const boot = { workers: makeWorker } as unknown as AppOptions;
    const unconfigure = configureDeclarativeBoot(ecologyFlag, boot);
    expect(typeof unconfigure).toBe('function');

    boot.workers?.('sim', 0);
    boot.workers?.('render', 0);
    expect(simMsgs).toHaveLength(0);
    expect(renderMsgs).toHaveLength(1);
    expect(isEcologyPortMessage(renderMsgs[0])).toBe(true);
    expect((renderMsgs[0] as Record<string, unknown>)[ECOLOGY_PORT_FLAG]).toBe(true);

    const stopBeforeImport = ecologyFlag.apply?.(fakeApp());
    stopBeforeImport?.();
    unconfigure?.();
    await import('../ecology/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
});
