// Pure Node unit tests for `web-world-screen-atlas` pose, ray projection, flag registration, and pass mirror (#4899).
import { deltaPosS } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import flag, { WORLD_SCREENS_FLAG } from '../../flags/web-world-screen-atlas.ts';
import { createLocalWorldScreensPassMirror, worldScreenRayFromView } from './pass-mirror.ts';
import {
  ATLAS_TABLET_HEIGHT_M,
  ATLAS_TABLET_WIDTH_M,
  basisFromCameraLook,
  buildScreenRay,
  computeAtlasTabletPose,
  smoothstep01,
} from './pose.ts';

const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;

describe('web-world-screen-atlas Node math & flag contract (#4899)', () => {
  it('registers ?flags=world-screens off by default under task web-world-screen-atlas', () => {
    expect(WORLD_SCREENS_FLAG).toBe('world-screens');
    expect(flag.name).toBe('world-screens');
    expect(flag.task).toBe('web-world-screen-atlas');
    expect(flag.defaultEnabled).toBe(false);
  });

  it('builds orthonormal camera basis matching +s/+u/+h and interpolates raise pose across wrap seams', () => {
    const fwdBasis = basisFromCameraLook([0, 0]);
    expect(fwdBasis.forward[0]).toBeCloseTo(1, 6);
    expect(fwdBasis.right[1]).toBeCloseTo(1, 6);
    expect(fwdBasis.up[2]).toBeCloseTo(1, 6);

    const pos = { ts0: Math.floor(spec.circumferenceM / 64) - 1, s: 63.95, u: 10, h: 15 };
    const lowered = computeAtlasTabletPose(spec, pos, [0, 0], 0);
    const raised = computeAtlasTabletPose(spec, pos, [0, 0], 1);

    expect(lowered.progress).toBe(0);
    expect(raised.progress).toBe(1);
    expect(smoothstep01(0.5)).toBeCloseTo(0.5, 6);
    // Raised tablet moves farther forward along +s across the seam and lifts up relative to lowered chest pose.
    expect(deltaPosS(pos, raised.pos, spec.circumferenceM)).toBeGreaterThan(
      deltaPosS(pos, lowered.pos, spec.circumferenceM),
    );
    expect(raised.pos.h).toBeGreaterThan(lowered.pos.h);
    expect(raised.yawRad).toBeCloseTo(Math.PI, 6);
  });

  it('intersects camera-space center rays onto the tablet quad and returns null when lowered to 0 screens', () => {
    const pos = { ts0: 10, s: 12, u: -4, h: 20 };
    const look: readonly [number, number] = [0.7, 0.25];
    const pose = computeAtlasTabletPose(spec, pos, look, 1);

    const pass = createLocalWorldScreensPassMirror(spec);
    pass.setScreens([
      {
        id: 'atlas',
        pose: { pos: pose.pos, yawRad: pose.yawRad, pitchRad: pose.pitchRad },
        sizeM: [ATLAS_TABLET_WIDTH_M, ATLAS_TABLET_HEIGHT_M],
        texture: null,
        version: 1,
      },
    ]);

    const hitCenter = pass.hitScreen(
      buildScreenRay(400, 355, { left: 0, top: 0, width: 800, height: 600 }, pos, look, 80),
    );
    expect(hitCenter).not.toBeNull();
    expect(hitCenter?.id).toBe('atlas');
    expect(hitCenter?.u ?? -1).toBeGreaterThan(0.15);
    expect(hitCenter?.u ?? 2).toBeLessThan(0.85);
    expect(hitCenter?.v ?? -1).toBeGreaterThan(0.15);
    expect(hitCenter?.v ?? 2).toBeLessThan(0.85);

    const viewRay = worldScreenRayFromView(pos, look[0], look[1]);
    expect(viewRay.origin).toBe(pos);

    const hitCorner = pass.hitScreen(
      buildScreenRay(20, 20, { left: 0, top: 0, width: 800, height: 600 }, pos, look, 80),
    );
    expect(hitCorner).toBeNull();

    // Lowered -> zero screens passed -> zero hits / zero draws.
    pass.setScreens([]);
    expect(
      pass.hitScreen(
        buildScreenRay(400, 355, { left: 0, top: 0, width: 800, height: 600 }, pos, look, 80),
      ),
    ).toBeNull();
  });
});
