// contract-hdr-output (#4891, docs/design/42-hdr-sky.md): the output range field and the
// hdrHeadroom dial are additive. Old messages and old uniform writers keep their meaning.
import { describe, expect, it } from 'vitest';
import {
  EXPOSURE_LANE,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  FRAME_UNIFORMS_BYTES,
  type FrameUniformValues,
  LIGHT_BLOCK_FLOATS,
  writeFrameUniforms,
} from './frame-uniforms.ts';
import { isMessage, type MainToRender, type RenderInit } from './messages.ts';
import {
  clampHdrHeadroom,
  HDR_HEADROOM_DEFAULT,
  HDR_HEADROOM_MAX,
  HDR_HEADROOM_OFF,
  isOutputRange,
  OUTPUT_RANGES,
  type OutputRange,
  QUALITY_PRESET_ALLOWS_HDR,
  QUALITY_PRESETS,
  resolveOutputRange,
} from './quality.ts';

const base: FrameUniformValues = {
  viewProj: Array.from({ length: 16 }, (_, i) => i + 1),
  invViewProj: Array.from({ length: 16 }, (_, i) => i + 1),
  originToCamera: [0, 0, 0, 0],
  ring: [0, 0, 0, 0],
  cameraRing: [0, 0, 0, 0],
  sunDir: [0, 0, 1, 1],
  sunColor: [1, 1, 1, 0],
  light: new Float32Array(LIGHT_BLOCK_FLOATS),
  viewport: [1280, 720, 1 / 1280, 1 / 720],
  time: [0, 0, 0, 2],
};

function write(v: FrameUniformValues): Float32Array {
  const out = new Float32Array(FRAME_UNIFORM_FLOATS);
  writeFrameUniforms(v, out);
  return out;
}

describe('output range', () => {
  it('has two values and reads anything else, or nothing, as standard', () => {
    expect([...OUTPUT_RANGES]).toEqual(['standard', 'extended']);
    expect(isOutputRange('standard')).toBe(true);
    expect(isOutputRange('extended')).toBe(true);
    expect(isOutputRange('hdr')).toBe(false);
    expect(isOutputRange(undefined)).toBe(false);
    expect(resolveOutputRange(undefined)).toBe('standard');
    expect(resolveOutputRange('extended')).toBe('extended');
    expect(resolveOutputRange('bogus' as OutputRange)).toBe('standard');
  });

  it('is optional on init and setQuality: messages without it are still valid', () => {
    const old: MainToRender = { v: 1, type: 'setQuality', quality: 'high', preset: 'ultra' };
    expect(isMessage(old)).toBe(true);
    expect(resolveOutputRange(old.outputRange)).toBe('standard');
    expect(clampHdrHeadroom(old.hdrHeadroom)).toBe(HDR_HEADROOM_OFF);

    const withRange: MainToRender = {
      v: 1,
      type: 'setQuality',
      quality: 'high',
      outputRange: 'extended',
      hdrHeadroom: 2.5,
    };
    expect(isMessage(withRange)).toBe(true);
    expect(resolveOutputRange(withRange.outputRange)).toBe('extended');

    // Type-level: the init message takes the same two optional fields.
    const init: Pick<RenderInit, 'outputRange' | 'hdrHeadroom'> = {};
    expect(resolveOutputRange(init.outputRange)).toBe('standard');
  });

  it('never allows extended output at the low preset', () => {
    expect(QUALITY_PRESET_ALLOWS_HDR.low).toBe(false);
    for (const p of QUALITY_PRESETS) {
      expect(QUALITY_PRESET_ALLOWS_HDR[p], p).toBe(p !== 'low');
    }
  });
});

describe('hdrHeadroom dial', () => {
  it('is off at 1, defaults to 2.5 when on, and is clamped to 1..4', () => {
    expect(HDR_HEADROOM_OFF).toBe(1);
    expect(HDR_HEADROOM_DEFAULT).toBe(2.5);
    expect(HDR_HEADROOM_MAX).toBe(4);
    expect(clampHdrHeadroom(undefined)).toBe(1);
    expect(clampHdrHeadroom(Number.NaN)).toBe(1);
    expect(clampHdrHeadroom(0)).toBe(1);
    expect(clampHdrHeadroom(-3)).toBe(1);
    expect(clampHdrHeadroom(2.5)).toBe(2.5);
    expect(clampHdrHeadroom(9)).toBe(4);
    expect(clampHdrHeadroom(Number.POSITIVE_INFINITY)).toBe(4);
  });

  it('lives in the spare fourth lane of exposure, so no offset or size changes', () => {
    expect(EXPOSURE_LANE).toEqual({ current: 0, previous: 1, compensation: 2, hdrHeadroom: 3 });
    // The whole layout as merged before this task (main at b3e61f0). Later additions go
    // after `artDials` (the season look, 62, added 8 floats), so only that tail grows.
    expect(FRAME_UNIFORM_OFFSETS).toMatchObject({
      viewProj: 0,
      invViewProj: 16,
      originToCamera: 32,
      ring: 36,
      cameraRing: 40,
      sunDir: 44,
      sunColor: 48,
      light: 52,
      viewport: 68,
      time: 72,
      prevViewProj: 76,
      cloudShadow: 92,
      jitter: 108,
      internalSize: 112,
      outputSize: 116,
      exposure: 120,
      wind: 124,
      artDials: 128,
    });
    expect(FRAME_UNIFORM_FLOATS).toBe(140);
    expect(FRAME_UNIFORMS_BYTES).toBe(560);
  });

  it('leaves the buffer exactly as before when the writer does not set it', () => {
    const at = FRAME_UNIFORM_OFFSETS.exposure + EXPOSURE_LANE.hdrHeadroom;
    // No exposure, no dial: the lane holds 0, as it did before. 0 and 1 both mean off.
    expect(write(base)[at]).toBe(0);
    // An exposure block passes through untouched.
    expect(write({ ...base, exposure: [1.5, 1.25, -1, 0] })[at]).toBe(0);
  });

  it('writes the dial into the lane when set, with or without an exposure block', () => {
    const O = FRAME_UNIFORM_OFFSETS;
    const at = O.exposure + EXPOSURE_LANE.hdrHeadroom;
    const a = write({ ...base, hdrHeadroom: 2.5 });
    expect(a[at]).toBe(2.5);
    expect(Array.from(a.subarray(O.exposure, O.exposure + 3))).toEqual([2, 2, 0]);

    const b = write({ ...base, exposure: [1.5, 1.25, -1, 0], hdrHeadroom: 3 });
    expect(Array.from(b.subarray(O.exposure, O.exposure + 4))).toEqual([1.5, 1.25, -1, 3]);

    // Nothing else moves: every other float equals the buffer written without the dial.
    const plain = write(base);
    for (let i = 0; i < FRAME_UNIFORM_FLOATS; i++) {
      if (i !== at) expect(a[i], `float ${i}`).toBe(plain[i]);
    }
  });
});
