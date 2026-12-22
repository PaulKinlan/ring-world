import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  AVATAR_INSTANCE_FLOATS,
  AVATAR_STORAGE_FLOATS,
  AVATAR_UNIFORM_FLOATS,
  type AvatarRenderInput,
  packExplorerAvatarsInto,
} from './avatars.ts';
import { GESTURE_RAISE_S, GestureEase, packSuitActor } from './gesture.ts';

/** What `suitArm` and `suitIsAgent` in explorer-suit.wgsl read back. */
function unpack(v: number) {
  const whole = Math.floor(v);
  return { agent: whole % 2 === 1, code: Math.floor(whole / 2), raise: (v - whole) / 0.9 };
}

describe('the packed actor value', () => {
  it('reads back for every agent, gesture and raise', () => {
    for (const agent of [false, true]) {
      for (const code of [0, 1, 2]) {
        for (const raise of [0, 0.5, 1]) {
          const got = unpack(Math.fround(packSuitActor(agent, code, raise)));
          expect(got.agent).toBe(agent);
          expect(got.code).toBe(code);
          expect(got.raise).toBeCloseTo(raise, 5);
        }
      }
    }
  });
});

describe('the arm', () => {
  const run = (ease: GestureEase, from: number, to: number, gesture?: 'wave' | 'light') => {
    let last = 0;
    for (let t = from; t <= to; t += 1 / 60) {
      ease.begin(t);
      last = ease.next('human:1', false, gesture, false);
    }
    return unpack(last);
  };

  it('rises, stays up, and comes down keeping its gesture', () => {
    const ease = new GestureEase();
    ease.begin(0);
    expect(ease.next('human:1', false, undefined, false)).toBe(0);
    const half = run(ease, 1 / 60, GESTURE_RAISE_S / 2, 'wave');
    expect(half.code).toBe(1);
    expect(half.raise).toBeGreaterThan(0.2);
    expect(half.raise).toBeLessThan(0.8);
    expect(run(ease, GESTURE_RAISE_S / 2, 1, 'wave').raise).toBeCloseTo(1, 5);
    const falling = run(ease, 1, 1 + GESTURE_RAISE_S / 2);
    expect(falling.code).toBe(1);
    expect(falling.raise).toBeLessThan(0.8);
    expect(run(ease, 1.2, 2)).toEqual({ agent: false, code: 0, raise: 0 });
  });

  it('is the same in the depth pass and the colour pass of one frame', () => {
    const ease = new GestureEase();
    ease.begin(5);
    ease.next('a', false, 'wave', false);
    ease.begin(5.05);
    const first = ease.next('a', false, 'wave', false);
    ease.begin(5.05);
    expect(ease.next('a', false, 'wave', false)).toBe(first);
  });

  it('still rises when frames take seconds', () => {
    const ease = new GestureEase();
    let last = 0;
    for (let t = 0; t <= 20; t += 2) {
      ease.begin(t);
      last = ease.next('a', false, 'wave', false);
    }
    expect(unpack(last).raise).toBeCloseTo(1, 5);
  });

  it('is simply up or down with reduced motion', () => {
    const ease = new GestureEase();
    ease.begin(1);
    expect(unpack(ease.next('a', true, 'light', true))).toMatchObject({ agent: true, code: 2 });
    expect(ease.next('a', true, undefined, true)).toBe(1);
  });
});

describe('the light', () => {
  const view = { ts0: 0, s: 0, u: 0, h: 2 };
  const modes = (gesture: AvatarRenderInput['gesture'], s: number, actorKind = 'human') => {
    const storage = new Float32Array(AVATAR_STORAGE_FLOATS);
    const res = packExplorerAvatarsInto(
      new Float32Array(AVATAR_UNIFORM_FLOATS),
      storage,
      [
        {
          id: 'x',
          actorKind: actorKind as 'human' | 'agent',
          form: 'explorer',
          pos: { ts0: 0, s, u: 0, h: 0 },
          yawRad: 0,
          ...(gesture ? { gesture } : {}),
        },
      ],
      debugRing(),
      view,
      0,
    );
    return Array.from({ length: res.instances }, (_, i) => storage[i * AVATAR_INSTANCE_FLOATS + 8]);
  };

  it('shows for a light at any distance, and for a wave only where no arm can be seen', () => {
    expect(modes('light', 10)).toEqual([0, 4]);
    expect(modes('light', 900)).toEqual([0, 4]);
    expect(modes('wave', 10)).toEqual([0]);
    expect(modes('wave', 300)).toEqual([0, 4]);
    expect(modes(undefined, 300)).toEqual([0]);
  });

  it('leaves the two instances per avatar as they were: an agent keeps its emblem', () => {
    expect(modes('light', 10, 'agent')).toEqual([0, 3]);
  });
});
