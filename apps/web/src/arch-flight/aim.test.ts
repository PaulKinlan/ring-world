import { fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { aimAtArch, describeAim, placeName, planLanding, projectToScreen } from './aim.ts';
import { angleBetween, directionTo, lookAlong } from './path.ts';

const spec: RingSpec = ringSpecFromName('amber-hollow').spec;
const C = spec.circumferenceM;
const eye: RingPos = fromAbsS(0.1 * C, C, 0, 12);

const lookAt = (p: RingPos) => lookAlong(directionTo(spec, eye, p));

describe('aiming at the arch', () => {
  it('finds the place under the crosshair', () => {
    const p = fromAbsS(0.4 * C, C, 0.2 * spec.widthM, 0);
    const aim = aimAtArch(spec, eye, lookAt(p));
    expect(aim?.home).toBe(false);
    expect(angleBetween(p, aim?.pos as RingPos, C)).toBeCloseTo(0, 6);
    expect((aim?.pos.u ?? 0) / spec.widthM).toBeCloseTo(0.2, 4);
  });

  it('takes a near miss of the thin far arch as a hit, inside the rims', () => {
    const [yaw, pitch] = lookAt(fromAbsS(0.4 * C, C, 0, 0));
    const aim = aimAtArch(spec, eye, [yaw + 0.1, pitch]);
    expect(Math.abs(aim?.pos.u ?? Number.NaN)).toBeLessThan(spec.widthM / 2);
  });

  it('offers nothing for the open sky or the horizon', () => {
    expect(aimAtArch(spec, eye, [Math.PI / 2, 0.6])).toBeNull();
    expect(aimAtArch(spec, eye, [0, 0.05])).toBeNull();
    expect(aimAtArch(spec, eye, [0, -0.5])).toBeNull();
    expect(aimAtArch(spec, eye, [0, Number.NaN])).toBeNull();
  });

  it('means the exact starting place when the aim is close to it', () => {
    const home = fromAbsS(0.35 * C, C, 100, 55);
    const [yaw, pitch] = lookAt(home);
    expect(aimAtArch(spec, eye, [yaw, pitch + 0.02], home)).toMatchObject({
      pos: home,
      home: true,
    });
    expect(aimAtArch(spec, eye, [yaw, pitch + 0.2], home)?.home).toBe(false);
  });

  it('says how far it is and what time it is there', () => {
    const aim = aimAtArch(spec, eye, lookAt(fromAbsS(0.4 * C, C, 0, 0)));
    if (!aim) throw new Error('no aim');
    expect(describeAim(spec, aim, 0)).toMatch(
      /^[\d,.]+ (million )?km away · \d\d:\d\d there, (night|dawn|day|dusk)$/,
    );
  });

  it('puts a place in the middle of the screen when looked at, and off it when behind', () => {
    const p = fromAbsS(0.3 * C, C, 0, 0);
    const look = lookAt(p);
    const mid = projectToScreen(spec, eye, look, p, 800, 600, 1);
    expect(mid?.x).toBeCloseTo(400, 6);
    expect(mid?.y).toBeCloseTo(300, 6);
    // Looking a little lower moves it up the screen.
    expect(projectToScreen(spec, eye, [look[0], look[1] - 0.1], p, 800, 600, 1)?.y).toBeLessThan(
      300,
    );
    expect(projectToScreen(spec, eye, [look[0] + Math.PI, 0], p, 800, 600, 1)).toBeNull();
  });
});

describe('landing', () => {
  it('sets the player on dry ground near the place, all round the ring', () => {
    const ctx = ringContext(spec);
    let walked = 0;
    let slowest = 0;
    for (let i = 0; i < 12; i++) {
      const target = fromAbsS((i / 12) * C, C, ((i % 5) / 5 - 0.4) * spec.widthM, 0);
      const t = performance.now();
      const land = planLanding(spec, ctx, target, spec.radiusM);
      slowest = Math.max(slowest, performance.now() - t);
      if (land.mode === 'walk') {
        walked++;
        expect(land.pos.h).toBeGreaterThan(ctx.waterLevelM);
        expect(land.pos.h).toBeGreaterThan(land.groundM);
      }
      const off = Math.abs(angleBetween(target, land.pos, C)) * spec.radiusM;
      expect(off).toBeLessThan(spec.radiusM * 0.041);
      expect(placeName(spec, ctx, land.pos).length).toBeGreaterThan(0);
    }
    console.info(`landings on foot: ${walked} of 12, slowest plan ${slowest.toFixed(1)} ms`);
    expect(walked).toBeGreaterThan(10);
  });
});
