import { fromAbsS } from '@arcward/core';
import { EYE_HEIGHT_M } from '@arcward/sim';
import { baseHeightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { ringSpecFromName } from '../world.ts';
import { clampBadgePosition } from './boot.ts';
import {
  ARCH_ARRIVAL_ALT_M,
  formatJumpDistance,
  formatQuickJumpBadge,
  intersectArchCylinder,
  isQuickJumpPosOnOptionBWindow,
  maxGroundJumpRangeM,
  planQuickJumpLanding,
  pointerRayDir,
  resolveQuickJumpOptionBPairs,
  resolveQuickJumpTarget,
  snapQuickJumpPosToLandStrip,
  wrapQuickJumpAbsS,
} from './target.ts';

const DEG = Math.PI / 180;

describe('quick-jump target math (#169)', () => {
  it('unprojects center and off-axis pointer rays in the ring camera basis', () => {
    const center = pointerRayDir(0, 0, Math.PI / 2, 0, 0, 16 / 9);
    expect(center[0]).toBeCloseTo(1, 9);
    expect(center[1]).toBeCloseTo(0, 9);
    expect(center[2]).toBeCloseTo(0, 9);

    // Clicking top-right (ndcX > 0, ndcY > 0) turns toward +u (right) and +h (up).
    const topRight = pointerRayDir(0, 0, Math.PI / 2, 0.5, 0.5, 1);
    expect(Math.hypot(topRight[0], topRight[1], topRight[2])).toBeCloseTo(1, 9);
    expect(topRight[0]).toBeGreaterThan(0);
    expect(topRight[1]).toBeGreaterThan(0);
    expect(topRight[2]).toBeGreaterThan(0);

    // Pitch +45° center ray points equally along +s and +h.
    const upArch = pointerRayDir(0, 45 * DEG, Math.PI / 2, 0, 0, 1);
    expect(upArch[0]).toBeCloseTo(Math.SQRT1_2, 9);
    expect(upArch[1]).toBeCloseTo(0, 9);
    expect(upArch[2]).toBeCloseTo(Math.SQRT1_2, 9);
  });

  it('intersects the overhead ring arch with exact chord distance 2R sin(|phi|/2) and misses past rim', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
    const start = fromAbsS(0, spec.circumferenceM, 0, 0);

    // Aiming at +45° along +s hits phi = +90° at chord distance sqrt(2) * R.
    const dir90 = pointerRayDir(0, 45 * DEG, Math.PI / 2, 0, 0, 1);
    const hit90 = intersectArchCylinder(spec, start, dir90);
    expect(hit90).not.toBeNull();
    expect(hit90?.distanceM).toBeCloseTo(Math.SQRT2 * spec.radiusM, -2);
    expect(hit90?.phiRad).toBeCloseTo(Math.PI / 2, 6);

    // Aiming straight up (+90°) hits the antipode at distance 2 * R.
    const hitAntipode = intersectArchCylinder(spec, start, [0, 0, 1]);
    expect(hitAntipode).not.toBeNull();
    expect(hitAntipode?.distanceM).toBeCloseTo(2 * spec.radiusM, -2);

    // Aiming sharply rimward (+u) escapes the ring band into open sky.
    const missRim = intersectArchCylinder(spec, start, [0, Math.SQRT1_2, Math.SQRT1_2]);
    expect(missRim).toBeNull();
  });

  it('resolves ground, arch, and sky targets and plans safe landings above terrain/water', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small', oceanFraction: 0.1 });
    const ctx = ringContext(spec);
    const base = fromAbsS(10_000, spec.circumferenceM, 0, 0);
    const groundH = baseHeightAt(ctx, base.ts0, base.s, base.u);
    const eye = { ...base, h: Math.max(groundH, ctx.waterLevelM) + 200 };

    // Aiming downward hits local ground terrain.
    const downDir = pointerRayDir(0, -45 * DEG, Math.PI / 2, 0, 0, 1);
    const groundTarget = resolveQuickJumpTarget(spec, ctx, eye, downDir);
    expect(groundTarget.kind).toBe('ground');
    if (groundTarget.kind !== 'ground') throw new Error('expected ground hit');
    expect(groundTarget.distanceM).toBeGreaterThan(50);
    expect(groundTarget.sector).toMatch(/^[a-z]+-[a-z]+$/);

    const groundLanding = planQuickJumpLanding(spec, ctx, groundTarget, 0.5);
    expect(groundLanding.look[0]).toBeCloseTo(0.5, 6);
    const landedTerrainH = baseHeightAt(
      ctx,
      groundLanding.pos.ts0,
      groundLanding.pos.s,
      groundLanding.pos.u,
    );
    expect(groundLanding.pos.h).toBeGreaterThanOrEqual(
      Math.max(landedTerrainH, ctx.waterLevelM) + EYE_HEIGHT_M - 0.5,
    );

    // Aiming +45° spinward hits the overhead arch and arrives in fly mode at +ARCH_ARRIVAL_ALT_M.
    const archDir = pointerRayDir(0, 45 * DEG, Math.PI / 2, 0, 0, 1);
    const archTarget = resolveQuickJumpTarget(spec, ctx, eye, archDir);
    expect(archTarget.kind).toBe('arch');
    if (archTarget.kind !== 'arch') throw new Error('expected arch hit');
    expect(archTarget.distanceM).toBeGreaterThan(spec.radiusM);

    const archLanding = planQuickJumpLanding(spec, ctx, archTarget, 0);
    expect(archLanding.mode).toBe('fly');
    const archTerrainH = baseHeightAt(
      ctx,
      archLanding.pos.ts0,
      archLanding.pos.s,
      archLanding.pos.u,
    );
    expect(archLanding.pos.h).toBeGreaterThanOrEqual(
      Math.max(archTerrainH, ctx.waterLevelM) + ARCH_ARRIVAL_ALT_M - 1,
    );

    // Aiming rimward into space yields open sky.
    const skyTarget = resolveQuickJumpTarget(spec, ctx, eye, [0, Math.SQRT1_2, Math.SQRT1_2]);
    expect(skyTarget).toEqual({ kind: 'sky' });
  });

  it('formats jump distances, badges, and clamped badge positions cleanly', () => {
    expect(formatJumpDistance(420)).toBe('420 m');
    expect(formatJumpDistance(14_200)).toBe('14.2 km');
    expect(formatJumpDistance(248_000_000_000)).toBe('248 million km');

    expect(formatQuickJumpBadge({ kind: 'sky' })).toContain('Open sky');
    expect(
      formatQuickJumpBadge({
        kind: 'ground',
        distanceM: 14_200,
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        sector: 'tavu-mirel',
        materialId: 3,
      }),
    ).toBe('Jump to tavu-mirel · Rock · 14.2 km');
    expect(
      formatQuickJumpBadge({
        kind: 'arch',
        distanceM: 248_000_000_000,
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        sector: 'kora-vane',
        materialId: 2,
      }),
    ).toBe('Jump across arch · kora-vane · Grass · 248 million km');

    // Badge near bottom-right corner clamps strictly inside viewport margins.
    const pos = clampBadgePosition(1270, 710, 260, 30, 1280, 720, 12);
    expect(pos.left).toBeGreaterThanOrEqual(12);
    expect(pos.left + 260).toBeLessThanOrEqual(1268);
    expect(pos.top).toBeGreaterThanOrEqual(12);
    expect(pos.top + 30).toBeLessThanOrEqual(708);
  });

  it('guards NaN/Infinity inputs across pointerRayDir, intersectArchCylinder, formatJumpDistance, maxGroundJumpRangeM & clampBadgePosition (#1852)', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });

    const dir = pointerRayDir(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
    );
    expect(dir.every(Number.isFinite)).toBe(true);
    expect(Math.hypot(dir[0], dir[1], dir[2])).toBeCloseTo(1, 6);

    // Non-finite pos.u must return null instead of returning an ArchCylinderHit with NaN u/uNorm.
    expect(
      intersectArchCylinder(spec, { ts0: 0, s: 0, u: Number.NaN, h: 100 }, [0, 0, 1]),
    ).toBeNull();
    // Non-finite spec dimensions and minDistM = NaN are handled safely.
    expect(
      intersectArchCylinder(
        { ...spec, radiusM: Number.POSITIVE_INFINITY },
        { ts0: 0, s: 0, u: 0, h: 100 },
        [0, 0, 1],
      ),
    ).toBeNull();
    // Extreme ts0 does not overflow sNorm0 to NaN.
    const extremeHit = intersectArchCylinder(
      spec,
      { ts0: 1e308, s: 1e308, u: 0, h: 100 },
      [0, 0, 1],
      Number.NaN,
    );
    expect(extremeHit).not.toBeNull();
    expect(Number.isFinite(extremeHit?.sNorm)).toBe(true);
    expect(Number.isFinite(extremeHit?.pos.ts0)).toBe(true);
    expect(Number.isFinite(extremeHit?.pos.s)).toBe(true);

    expect(formatJumpDistance(Number.NaN)).toBe('0 m');
    expect(formatJumpDistance(Number.POSITIVE_INFINITY)).toBe('0 m');
    expect(formatJumpDistance(-50)).toBe('0 m');
    expect(maxGroundJumpRangeM({ ...spec, radiusM: Number.NaN })).toBe(2_000);

    const badge = clampBadgePosition(
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
    );
    expect(Number.isFinite(badge.left)).toBe(true);
    expect(Number.isFinite(badge.top)).toBe(true);

    // Sub-tile precision at large ts0 (1e16) is preserved via modulo reduction before tile addition.
    const halfTileHit = intersectArchCylinder(spec, { ts0: 1e16, s: 256, u: 0, h: 100 }, [0, 0, 1]);
    expect(halfTileHit).not.toBeNull();
    expect(Number.isFinite(halfTileHit?.sNorm)).toBe(true);

    // resolveQuickJumpTarget and planQuickJumpLanding reject NaN/degenerate specs & NaN waterLevelM safely.
    const ctx = ringContext(spec);
    expect(
      resolveQuickJumpTarget(spec, ctx, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, [1, 0, 0]),
    ).toEqual({ kind: 'sky' });
    expect(resolveQuickJumpTarget(spec, ctx, { ts0: 0, s: 0, u: 0, h: 0 }, [0, 0, 0])).toEqual({
      kind: 'sky',
    });
    expect(
      resolveQuickJumpTarget(
        { ...spec, radiusM: -1 },
        ctx,
        { ts0: 0, s: 0, u: 0, h: 0 },
        [1, 0, 0],
      ),
    ).toEqual({ kind: 'sky' });

    const safeLanding = planQuickJumpLanding(
      spec,
      { ...ctx, waterLevelM: Number.NaN },
      {
        kind: 'ground',
        distanceM: 50,
        pos: { ts0: 0, s: 50, u: 0, h: 0 },
        sector: 'kalo',
        materialId: 2,
      },
      Number.NaN,
    );
    expect(Number.isFinite(safeLanding.pos.h)).toBe(true);
    expect(safeLanding.look[0]).toBe(0);

    expect(
      formatQuickJumpBadge({
        kind: 'ground',
        distanceM: 120,
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        sector: '',
        materialId: Number.NaN as unknown as number,
      }),
    ).toBe('Jump to unknown-sector · Terrain · 120 m');
  });

  it('snaps O’Neill Option B glass-bay ground landings onto solid land strips with overflow-safe wrap', () => {
    expect(
      resolveQuickJumpOptionBPairs({ ends: 'caps', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(
      resolveQuickJumpOptionBPairs({ ends: 'caps', bands: 3, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(
      resolveQuickJumpOptionBPairs({
        ends: 'caps',
        bands: undefined,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(3);
    expect(
      resolveQuickJumpOptionBPairs({
        ends: 'caps',
        bands: Number.NaN,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(3);
    expect(
      resolveQuickJumpOptionBPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolveQuickJumpOptionBPairs({ ends: 'rim', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(0);

    const wrapped = wrapQuickJumpAbsS({ ts0: 1e305, s: 12.5 }, 12_000);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(12_000);

    const base = ringSpecFromName('amber-hollow', { ringClass: 'small', oceanFraction: 0.1 }).spec;
    const optionBSpec = {
      ...base,
      ends: 'caps' as const,
      bands: undefined,
      generator: ' ONEILL-BANDED-V1 ',
    };
    const ctx = ringContext(optionBSpec);
    const C = optionBSpec.circumferenceM;
    const glassPos = fromAbsS((C / 3) * 0.75, C, 0, 10);
    expect(isQuickJumpPosOnOptionBWindow(optionBSpec, glassPos)).toBe(true);

    const snapped = snapQuickJumpPosToLandStrip(optionBSpec, glassPos);
    expect(isQuickJumpPosOnOptionBWindow(optionBSpec, snapped)).toBe(false);

    const landing = planQuickJumpLanding(
      optionBSpec,
      ctx,
      {
        kind: 'ground',
        distanceM: 200,
        pos: glassPos,
        sector: 'kalo-ri',
        materialId: 3,
      },
      0.25,
    );
    expect(isQuickJumpPosOnOptionBWindow(optionBSpec, landing.pos)).toBe(false);
    expect(Number.isFinite(landing.pos.h)).toBe(true);

    // Prototype keys on materialId never leak Object.prototype values.
    expect(
      formatQuickJumpBadge({
        kind: 'ground',
        distanceM: 50,
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        sector: 'kalo-ri',
        materialId: 'toString' as unknown as number,
      }),
    ).toBe('Jump to kalo-ri · Terrain · 50 m');

    // Exact modular wrap stays finite at ts0 = 1e305 even with huge circumferenceM, and rejects arrays.
    const hugeCirc = 1e307;
    const wrappedHuge = wrapQuickJumpAbsS({ ts0: 1e305, s: 1e306 }, hugeCirc);
    expect(Number.isFinite(wrappedHuge)).toBe(true);
    expect(wrappedHuge).toBeGreaterThanOrEqual(0);
    expect(wrappedHuge).toBeLessThan(hugeCirc);
    expect(wrapQuickJumpAbsS([] as unknown as { ts0: number; s: number }, 10_000)).toBe(0);
    expect(resolveQuickJumpOptionBPairs([] as unknown as typeof optionBSpec)).toBe(0);
    expect(
      intersectArchCylinder(
        optionBSpec,
        { ts0: 0, s: 0, u: 0, h: 10 },
        null as unknown as readonly [number, number, number],
      ),
    ).toBeNull();
  });
});
