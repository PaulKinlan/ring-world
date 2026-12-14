// Tests for lazy `?flags=building` registration (docs/tasks/web-building-flag.md, #1382).
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import buildingFlag, { BUILDING_FLAG } from './building.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeApp(spec = ringSpecFromName('amber-reach').spec): App {
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [BUILDING_FLAG] },
    flags: [BUILDING_FLAG],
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

describe('flags/building (#1382)', () => {
  it('registers the canonical building feature flag metadata', () => {
    expect(BUILDING_FLAG).toBe('building');
    expect(buildingFlag.name).toBe('building');
    expect(buildingFlag.task).toBe('web-building-flag');
    expect(buildingFlag.turnsOn).toMatch(/build|shelter/i);
  });

  it('is a no-op when app.spec is missing', () => {
    const cleanup = buildingFlag.apply?.({ spec: undefined } as unknown as App);
    expect(cleanup).toBeUndefined();
  });

  it('lazy-loads boot controller and stops cleanly before or after dynamic import resolves', async () => {
    const cleanupImmediate = buildingFlag.apply?.(fakeApp());
    expect(typeof cleanupImmediate).toBe('function');
    cleanupImmediate?.();

    const cleanup = buildingFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await import('../building/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    cleanup?.();
    cleanup?.();
  });

  it('transfers dedicated MessagePort to the render worker during configure() and cleans up on dispose', () => {
    const sent: Array<{ kind: string; msg: unknown; transfer?: Transferable[] }> = [];
    const boot: { workers?: (kind: 'render' | 'sim', index?: number) => Worker } = {
      workers: (kind: 'render' | 'sim') =>
        ({
          postMessage(msg: unknown, transfer?: Transferable[]) {
            sent.push({ kind, msg, transfer });
          },
        }) as unknown as Worker,
    };

    const cleanupConfigure = configureDeclarativeBoot(buildingFlag, boot as unknown as AppOptions);
    expect(typeof cleanupConfigure).toBe('function');

    boot.workers?.('sim', 0);
    expect(sent).toHaveLength(0);

    boot.workers?.('render', 0);
    expect(sent).toHaveLength(1);
    const msg = sent[0]?.msg as { __arcwardBuildingRenderPort?: boolean; port?: MessagePort };
    expect(msg.__arcwardBuildingRenderPort).toBe(true);
    expect(sent[0]?.transfer?.[0] === msg.port).toBe(true);

    cleanupConfigure?.();
    msg.port?.close?.();
  });
});
