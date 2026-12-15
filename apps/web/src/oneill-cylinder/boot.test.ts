// Unit tests for ?flags=oneill-cylinder habitat switcher & HUD v2 (#2219).
import { absS, PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { createLightSample, frameDayFractionAt, frameLightAtInto } from '@arcward/light';
import { isCappedCylinder, ONEILL_CYLINDER_FLAG, ONEILL_CYLINDER_PRESETS } from '@arcward/render';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import oneillFlag from '../flags/oneill-cylinder.ts';
import { addressFromView, buildRing } from '../world.ts';
import {
  attachOneillCylinder,
  ONEILL_CYLINDER_CSS,
  resolveInitialCylinderSelection,
} from './boot.ts';
import {
  buildAxisVistaWarpPose,
  buildLandStripWarpPose,
  buildOneillHudReadout,
  buildOneillPresetUrl,
  clampOneillCylinderAltitudeM,
  computeOneillEffectiveGravityG,
  formatDistanceKmOrM,
  ONEILL_SAFE_CEILING_FRAC,
  resolveOneillHudBandPairs,
  wrapOneillHudAbsS,
} from './model.ts';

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

  it('boots and switches glasshouse cylinders at physical noon and writes noon back to the URL', async () => {
    const { app, updates, resolveStarted } = makeMockApp(buildRing('glasshouse', {}).spec);
    const flags = [ONEILL_CYLINDER_FLAG, 'cylinder-light-sources'];
    Object.assign(app, { flags, address: { ...app.address, ring: 'glasshouse', flags, t: 0.5 } });
    const ctrl = attachOneillCylinder(app, { headless: true, initialSelection: 'deep-cylinder' });
    resolveStarted(true);
    await app.started;
    ctrl.select('banded-cylinder');
    expect(updates).toHaveLength(2);
    for (const { spec, spawn, timeS } of updates) {
      const s = absS(spawn);
      expect(frameDayFractionAt(spec, s, timeS, true)).toBeCloseTo(0.5, 10);
      const light = frameLightAtInto(spec, s, 0, timeS, createLightSample(), true);
      expect(light.sunVisible).toBeGreaterThan(0);
      const view = { pos: spawn, look: [0, 0] as [number, number], timeS };
      expect(addressFromView(spec, app.address, view).t).toBeCloseTo(0.5, 10);
    }
    ctrl.stop();
  });

  it('registers ?flags=oneill-cylinder cleanly', () => {
    expect(oneillFlag.name).toBe('oneill-cylinder');
    expect(oneillFlag.task).toBe('oneill-cylinder-renderer');
  });

  it('parses ?cylinder= / ?preset= / ?bands= query overrides safely with deep-cylinder default and legacy aliases', () => {
    expect(resolveInitialCylinderSelection('')).toBe('deep-cylinder');
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder')).toBe('deep-cylinder');
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder&cylinder=closed-cylinder')).toBe(
      'closed-cylinder',
    );
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder&cylinder=island-three')).toBe(
      'closed-cylinder',
    );
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder&preset=banded-cylinder')).toBe(
      'banded-cylinder',
    );
    expect(
      resolveInitialCylinderSelection('?flags=oneill-cylinder&preset=island-three-banded'),
    ).toBe('banded-cylinder');
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder&cylinder=rama')).toBe(
      'deep-cylinder',
    );
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder&cylinder=heavens-river')).toBe(
      'topopolis',
    );
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder&ends=caps&bands=6')).toBe(
      'banded-cylinder',
    );
    expect(resolveInitialCylinderSelection('?cylinder=OPEN')).toBe('open');
    expect(resolveInitialCylinderSelection('?flags=oneill-cylinder&cylinder=topopolis')).toBe(
      'topopolis',
    );
    expect(resolveInitialCylinderSelection('?cylinder=unknown')).toBe('deep-cylinder');
  });

  it('switches into Deep Cylinder on boot, toggles Closed/Banded Cylinder and Open Ring, and cleans up on stop()', async () => {
    const { app, updates, simSent, resolveStarted } = makeMockApp(baseSpec);
    const ctrl = attachOneillCylinder(app, {
      document: undefined,
      search: '?flags=oneill-cylinder',
    });
    expect(ctrl.selection).toBe('deep-cylinder');
    expect(updates).toHaveLength(0);

    resolveStarted(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(updates).toHaveLength(1);
    const first = updates[0] as AppRingUpdate;
    expect(isCappedCylinder(first.spec)).toBe(true);
    expect(first.spec.radiusM).toBe(8_000);
    expect(first.spec.widthM).toBe(50_000);
    expect(first.spec.circumferenceM).toBe(ONEILL_CYLINDER_PRESETS['deep-cylinder'].circumferenceM);
    expect(first.spec.circumferenceM).toBe(49_152);
    expect(first.spec.rimWallHeightM).toBe(0);
    expect(first.altM).toBe(4_800);
    expect(first.look[0]).toBeCloseTo(Math.PI / 2, 5);
    expect(simSent).toContainEqual({ v: 1, type: 'setMode', mode: 'fly' });

    ctrl.select('banded-cylinder');
    expect(updates).toHaveLength(2);
    const second = updates[1] as AppRingUpdate;
    expect(isCappedCylinder(second.spec)).toBe(true);
    expect(second.spec.radiusM).toBe(3_200);
    expect(second.spec.widthM).toBe(32_000);
    expect(second.spec.circumferenceM).toBe(
      ONEILL_CYLINDER_PRESETS['banded-cylinder'].circumferenceM,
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
    ctrl.select('deep-cylinder');
    expect(updates).toHaveLength(3);
  });

  it('attaches headless for the ring picker: no switch on boot, then a live switch to the topopolis', async () => {
    const { app, updates, resolveStarted } = makeMockApp(baseSpec);
    const ctrl = attachOneillCylinder(app, { headless: true, initialSelection: 'open' });
    expect(ctrl.selection).toBe('open');
    resolveStarted(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(updates).toHaveLength(0);

    ctrl.select('topopolis');
    expect(updates).toHaveLength(1);
    const spec = (updates[0] as AppRingUpdate).spec;
    expect(isCappedCylinder(spec)).toBe(true);
    expect(spec.generator).toBe('topopolis-v1');
    expect(spec.radiusM).toBe(ONEILL_CYLINDER_PRESETS.topopolis.radiusM);
    expect(ctrl.selection).toBe('topopolis');
    ctrl.stop();
  });

  it('ignores boot activation when app.started resolves false or stops before ready', async () => {
    const { app, updates, resolveStarted } = makeMockApp(baseSpec);
    const ctrl = attachOneillCylinder(app, { search: '?cylinder=deep-cylinder' });
    ctrl.stop();
    resolveStarted(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(updates).toHaveLength(0);
  });
});

describe('oneill-cylinder HUD v2 telemetry, warps, preset links & capture-phase Escape (#2219)', () => {
  const baseSpec = buildRing('velvet-ridge', {}).spec;

  it('normalizes Option B even (6) & odd (3) bands, computes g(h), ceiling clamps & strip labels', () => {
    const bandedEven: RingSpec = {
      ...baseSpec,
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      gravityG: 1,
    };
    const bandedOdd: RingSpec = { ...bandedEven, bands: 3 };
    const optionA: RingSpec = { ...bandedEven, bands: 1 };
    const deep: RingSpec = {
      ...baseSpec,
      ends: 'caps',
      bands: 0,
      generator: 'rama-sea-v1',
      radiusM: 8_000,
      widthM: 50_000,
      circumferenceM: 49_152,
      gravityG: 0.5,
    };

    expect(resolveOneillHudBandPairs(baseSpec)).toBe(0);
    expect(resolveOneillHudBandPairs(bandedEven)).toBe(3);
    expect(resolveOneillHudBandPairs(bandedOdd)).toBe(3);
    expect(resolveOneillHudBandPairs(optionA)).toBe(0);

    // Effective spin gravity g(h) = g_surface * max(0, 1 - h / R).
    expect(computeOneillEffectiveGravityG(baseSpec, 100)).toBeNull();
    expect(computeOneillEffectiveGravityG(bandedEven, 1_600)).toBeCloseTo(0.5, 5);
    expect(computeOneillEffectiveGravityG(deep, 4_000)).toBeCloseTo(0.25, 5);

    // Safe ceiling clamping <= 0.85 R.
    expect(clampOneillCylinderAltitudeM(bandedEven, 9_999)).toBe(
      Math.floor(3_200 * ONEILL_SAFE_CEILING_FRAC),
    );
    expect(clampOneillCylinderAltitudeM(bandedEven, 10)).toBe(60);

    // Strip readouts for Land Strip 1/3, Window Strip 1/3, Continuous Land, Deep Cylinder & Open Ring.
    const landReadout = buildOneillHudReadout(bandedEven, { ts0: 0, s: 1_700, u: 0, h: 1_600 });
    expect(landReadout.habitatClass).toBe('Closed Cylinder · 3+3 Banded');
    expect(landReadout.stripKind).toBe('land');
    expect(landReadout.stripLabel).toBe('Land Strip 1/3');
    expect(landReadout.radiusLabel).toBe('3.20 km');
    expect(landReadout.lengthLabel).toBe('32.0 km');
    expect(landReadout.gravityLabel).toBe('0.50 g');

    const winReadout = buildOneillHudReadout(bandedOdd, { ts0: 0, s: 5_100, u: 0, h: 0 });
    expect(winReadout.stripKind).toBe('window');
    expect(winReadout.stripLabel).toBe('Window Strip 1/3');

    const contReadout = buildOneillHudReadout(optionA, { ts0: 0, s: 100, u: 0, h: 800 });
    expect(contReadout.habitatClass).toBe('Closed Cylinder · Option A');
    expect(contReadout.stripLabel).toBe('Continuous Land');

    const deepReadout = buildOneillHudReadout(deep, { ts0: 0, s: 100, u: 0, h: 4_000 });
    expect(deepReadout.habitatClass).toBe('Deep Cylinder · 49 km');
    expect(deepReadout.gravityLabel).toBe('0.25 g');

    const openReadout = buildOneillHudReadout(baseSpec, { ts0: 0, s: 100, u: 0, h: 50 });
    expect(openReadout.isCylinder).toBe(false);
    expect(openReadout.stripLabel).toBe('Open Ring');
    expect(openReadout.gravityLabel).toBe('—');
  });

  it('builds safe Land Strip 1/2/3 & Zero-G Axis Vista (0.72 R) warps and shareable preset URLs', () => {
    const banded: RingSpec = {
      ...baseSpec,
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      gravityG: 1,
    };

    const s1 = buildLandStripWarpPose(banded, 1);
    const s2 = buildLandStripWarpPose(banded, 2);
    const s3 = buildLandStripWarpPose(banded, 3);
    expect(s1 && absS(s1.pos) / banded.circumferenceM).toBeCloseTo(1 / 12, 4);
    expect(s2 && absS(s2.pos) / banded.circumferenceM).toBeCloseTo(5 / 12, 4);
    expect(s3 && absS(s3.pos) / banded.circumferenceM).toBeCloseTo(9 / 12, 4);
    expect(s1?.pos.h ?? 0).toBeLessThanOrEqual(Math.floor(banded.radiusM * 0.85));

    // Axis vista sits at 0.72 R and snaps off Option B window strips onto solid land.
    const axisFromWin = buildAxisVistaWarpPose(banded, { ts0: 0, s: 5_100, u: 4_000, h: 100 });
    expect(axisFromWin?.pos.h).toBe(Math.round(3_200 * 0.72));
    expect(axisFromWin?.pos.u).toBe(0);
    expect(axisFromWin && buildOneillHudReadout(banded, axisFromWin.pos).stripKind).toBe('land');

    // Open ring returns null cleanly (no unsafe warps).
    expect(buildLandStripWarpPose(baseSpec, 1)).toBeNull();
    expect(buildAxisVistaWarpPose(baseSpec)).toBeNull();

    // Shareable preset URLs preserve existing flags and path, normalizing legacy aliases.
    const urlBanded = buildOneillPresetUrl(
      'banded-cylinder',
      '?flags=living-explore,oneill-cylinder&preset=deep-cylinder',
      '/r/velvet-ridge',
    );
    expect(urlBanded).toContain('/r/velvet-ridge?');
    expect(urlBanded).toContain('flags=living-explore%2Coneill-cylinder');
    expect(urlBanded).toContain('cylinder=banded-cylinder');
    expect(urlBanded).toContain('bands=6');
    expect(urlBanded).not.toContain('preset=');

    const urlDeep = buildOneillPresetUrl('rama', '?cylinder=banded-cylinder&bands=6', '/');
    expect(urlDeep).toContain('flags=oneill-cylinder');
    expect(urlDeep).toContain('cylinder=deep-cylinder');
    expect(urlDeep).not.toContain('bands=');
  });

  it('dispatches fly-mode teleports for Land Strip 1/2/3 & Axis Vista and blocks warps on Open Ring', async () => {
    const { app, simSent, resolveStarted } = makeMockApp(baseSpec);
    const ctrl = attachOneillCylinder(app, {
      document: undefined,
      search: '?flags=oneill-cylinder&cylinder=banded-cylinder',
    });
    resolveStarted(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(ctrl.warpToLandStrip(2)).toBe(true);
    expect(simSent).toContainEqual(
      expect.objectContaining({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' }),
    );
    const tpLand2 = [...simSent]
      .reverse()
      .find((m) => (m as { type?: string }).type === 'teleport') as
      | { pos: { ts0: number; s: number; u: number; h: number } }
      | undefined;
    expect(tpLand2).toBeDefined();
    expect(tpLand2 && absS(tpLand2.pos) / (app.spec?.circumferenceM ?? 1)).toBeCloseTo(5 / 12, 4);

    expect(ctrl.warpToAxisVista()).toBe(true);
    const tpAxis = [...simSent]
      .reverse()
      .find((m) => (m as { type?: string }).type === 'teleport') as
      | { pos: { h: number; u: number } }
      | undefined;
    expect(tpAxis?.pos.h).toBe(Math.round(3_200 * 0.72));
    expect(tpAxis?.pos.u).toBe(0);

    // Switching to Open Ring disables warps cleanly (zero extra sim.send calls).
    ctrl.select('open');
    const countBefore = simSent.length;
    expect(ctrl.warpToLandStrip(1)).toBe(false);
    expect(ctrl.warpToAxisVista()).toBe(false);
    expect(simSent.length).toBe(countBefore);

    ctrl.stop();
  });

  it('honors explicit Option A bands, wraps extreme ts0=1e305, fixes 999.6m rounding, blocks // URLs & isolates rejected app.started', async () => {
    // Explicit Option A (bands: 1) overrides oneill-banded-v1 generator; trimmed mixed-case defaults to 3.
    expect(
      resolveOneillHudBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(resolveOneillHudBandPairs({ ends: 'caps', generator: '  ONeill-Banded-v1  ' })).toBe(3);
    expect(resolveOneillHudBandPairs([] as unknown as RingSpec)).toBe(0);

    // Extreme ts0 = 1e305 & s = 1e308 stay finite across wrapOneillHudAbsS, buildOneillHudReadout & buildAxisVistaWarpPose.
    expect(Number.isFinite(wrapOneillHudAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 0 }, 20_480))).toBe(
      true,
    );
    const bandedSpec = {
      ...baseSpec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1',
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      gravityG: 1,
    };
    const extremeReadout = buildOneillHudReadout(bandedSpec, {
      ts0: 1e305,
      s: 1e308,
      u: 0,
      h: 200,
    });
    expect(extremeReadout.stripKind === 'land' || extremeReadout.stripKind === 'window').toBe(true);
    const axisPose = buildAxisVistaWarpPose(bandedSpec, {
      ts0: 1e305,
      s: 1e308,
      u: 0,
      h: 200,
    });
    expect(axisPose).not.toBeNull();
    expect(Number.isFinite(axisPose?.pos.s)).toBe(true);

    // Distance rounding boundary: 999.6 m -> '1.00 km' (not '1000 m').
    expect(formatDistanceKmOrM(999.6)).toBe('1.00 km');
    expect(formatDistanceKmOrM(9_999.6)).toBe('10.0 km');

    // Protocol-relative & control-char paths neutralized in buildOneillPresetUrl.
    expect(buildOneillPresetUrl('deep-cylinder', '', '//evil.example')).toMatch(/^\/\?/);
    expect(buildOneillPresetUrl('deep-cylinder', '', '/\\evil.example')).toMatch(/^\/\?/);
    expect(buildOneillPresetUrl('deep-cylinder', '', '/bad\npath')).toMatch(/^\/\?/);

    // 5 Clean View selectors + mobile 100dvw/100dvh/36px before forced-colors.
    expect(ONEILL_CYLINDER_CSS).not.toContain('!important');
    expect(ONEILL_CYLINDER_CSS).toContain('body.aw-clean .aw-oneill-pill');
    expect(ONEILL_CYLINDER_CSS).toContain('.aw-ui.aw-clean .aw-oneill-popover');
    expect(ONEILL_CYLINDER_CSS).toContain('100dvw');
    expect(ONEILL_CYLINDER_CSS).toContain('100dvh');
    expect(ONEILL_CYLINDER_CSS.indexOf('@media (max-width: 680px)')).toBeGreaterThan(-1);
    expect(ONEILL_CYLINDER_CSS.indexOf('@media (max-width: 680px)')).toBeLessThan(
      ONEILL_CYLINDER_CSS.indexOf('@media (forced-colors: active)'),
    );

    // Rejected app.started produces zero unhandled rejection; invalid select('toString') ignored.
    const rejectedApp = {
      spec: baseSpec,
      started: Promise.reject(new Error('boot aborted')),
    } as unknown as App;
    const ctrl = attachOneillCylinder(rejectedApp, { document: undefined });
    ctrl.select('toString' as unknown as 'deep-cylinder');
    expect(ctrl.selection).toBe('deep-cylinder');
    await Promise.resolve();
    ctrl.stop();
  });
});
