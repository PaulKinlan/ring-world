// Unit tests for ?flags=oneill-cylinder habitat switcher & flag wiring (#2219).
import { absS, type RingSpec } from '@arcward/core';
import { isCappedCylinder, ONEILL_CYLINDER_FLAG, ONEILL_CYLINDER_PRESETS } from '@arcward/render';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import oneillFlag from '../flags/oneill-cylinder.ts';
import { buildRing } from '../world.ts';
import { attachOneillCylinder, resolveInitialCylinderSelection } from './boot.ts';

function makeMockApp(baseSpec: RingSpec): {
  app: App;
  updates: AppRingUpdate[];
  simSent: unknown[];
  resolveStarted: (ok: boolean) => void;
} {
  const updates: AppRingUpdate[] = [];
  const simSent: unknown[] = [];
  let resolveStarted!: (ok: boolean) => void;
  const started = new Promise<boolean>((res) => {
    resolveStarted = res;
  });
  let activeSpec: RingSpec = baseSpec;
  const app = {
    get spec() {
      return activeSpec;
    },
    address: {
      ring: 'velvet-ridge',
      overrides: {},
      flags: [ONEILL_CYLINDER_FLAG],
    },
    flags: [ONEILL_CYLINDER_FLAG],
    started,
    sim: {
      send: vi.fn((msg: unknown) => {
        simSent.push(msg);
      }),
    },
    readCurrentView: () => ({
      pos: { ts0: 0, s: 120, u: 0, h: 50 },
      look: [0, 0.1] as const,
      timeS: 1000,
      mode: 'walk' as const,
    }),
    updateRing: vi.fn((next: AppRingUpdate) => {
      activeSpec = next.spec;
      updates.push(next);
    }),
  } as unknown as App;
  return { app, updates, simSent, resolveStarted };
}

describe('web oneill-cylinder flag & boot (#2219)', () => {
  const baseSpec = buildRing('velvet-ridge', {}).spec;

  it('registers ?flags=oneill-cylinder cleanly', () => {
    expect(oneillFlag.name).toBe('oneill-cylinder');
    expect(oneillFlag.task).toBe('oneill-cylinder-renderer');
  });

  it('parses ?cylinder= / ?preset= / ?bands= query overrides safely with rama default', () => {
    expect(resolveInitialCylinderSelection('')).toBe('rama');
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder')).toBe('rama');
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder&cylinder=island-three')).toBe(
      'island-three',
    );
    expect(
      resolveInitialCylinderSelection('?flags=oneill-cylinder&preset=island-three-banded'),
    ).toBe('island-three-banded');
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder&ends=caps&bands=6')).toBe(
      'island-three-banded',
    );
    expect(resolveInitialCylinderSelection('?cylinder=OPEN')).toBe('open');
    expect(resolveInitialCylinderSelection('?cylinder=unknown')).toBe('rama');
  });

  it('switches into Rama on boot, toggles Island Three and Open Ring, and cleans up on stop()', async () => {
    const { app, updates, simSent, resolveStarted } = makeMockApp(baseSpec);
    const ctrl = attachOneillCylinder(app, {
      document: undefined,
      search: '?flags=oneill-cylinder',
    });
    expect(ctrl.selection).toBe('rama');
    expect(updates).toHaveLength(0);

    resolveStarted(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(updates).toHaveLength(1);
    const first = updates[0] as AppRingUpdate;
    expect(isCappedCylinder(first.spec)).toBe(true);
    expect(first.spec.radiusM).toBe(8_000);
    expect(first.spec.widthM).toBe(50_000);
    expect(first.spec.circumferenceM).toBe(ONEILL_CYLINDER_PRESETS.rama.circumferenceM);
    expect(first.spec.circumferenceM).toBe(49_152);
    expect(first.spec.rimWallHeightM).toBe(0);
    expect(first.altM).toBe(4_800);
    expect(first.look[0]).toBeCloseTo(Math.PI / 2, 5);
    expect(simSent).toContainEqual({ v: 1, type: 'setMode', mode: 'fly' });

    ctrl.select('island-three-banded');
    expect(updates).toHaveLength(2);
    const second = updates[1] as AppRingUpdate;
    expect(isCappedCylinder(second.spec)).toBe(true);
    expect(second.spec.radiusM).toBe(3_200);
    expect(second.spec.widthM).toBe(32_000);
    expect(second.spec.circumferenceM).toBe(
      ONEILL_CYLINDER_PRESETS['island-three-banded'].circumferenceM,
    );
    expect(second.spec.circumferenceM).toBe(20_480);
    expect(second.spec.bands).toBe(6);
    expect(second.spec.generator).toBe('oneill-banded-v1');
    expect(second.spec.oceanFraction).toBe(baseSpec.oceanFraction);
    expect(absS(second.spawn) / second.spec.circumferenceM).toBeCloseTo(1 / 12, 5);

    ctrl.select('open');
    expect(updates).toHaveLength(3);
    const third = updates[2] as AppRingUpdate;
    expect(isCappedCylinder(third.spec)).toBe(false);
    expect(third.spec.radiusM).toBe(baseSpec.radiusM);

    ctrl.stop();
    ctrl.select('rama');
    expect(updates).toHaveLength(3);
  });

  it('ignores boot activation when app.started resolves false or stops before ready', async () => {
    const { app, updates, resolveStarted } = makeMockApp(baseSpec);
    const ctrl = attachOneillCylinder(app, { search: '?cylinder=rama' });
    ctrl.stop();
    resolveStarted(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(updates).toHaveLength(0);
  });
});
