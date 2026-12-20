import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  FRAME_UNIFORMS_BYTES,
  NEUTRAL_SEASON_LOOK,
} from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  FRAME_UNIFORMS_GLSL,
  FRAME_UNIFORMS_GLSL_FIELDS,
  WebGl2UniformWriter,
} from './uniforms-glsl.ts';

describe('FRAME_UNIFORMS_GLSL std140 layout parity', () => {
  it('matches every field offset in @arcward/core FRAME_UNIFORM_OFFSETS and totals 560 bytes', () => {
    const coreKeys = Object.keys(FRAME_UNIFORM_OFFSETS) as (keyof typeof FRAME_UNIFORM_OFFSETS)[];
    expect(FRAME_UNIFORMS_GLSL_FIELDS.map((f) => f.name)).toEqual(coreKeys);

    // Parse declared order directly from the GLSL block source to prevent doc/table drift.
    const decls = [...FRAME_UNIFORMS_GLSL.matchAll(/^\s+(mat4|vec4)\s+([A-Za-z0-9_]+)(\[4\])?;/gm)];
    expect(decls.map((m) => m[2])).toEqual(coreKeys);

    let runningBytes = 0;
    for (const field of FRAME_UNIFORMS_GLSL_FIELDS) {
      const expectedFloatOffset = FRAME_UNIFORM_OFFSETS[field.name];
      expect(field.floatOffset).toBe(expectedFloatOffset);
      expect(field.byteOffset).toBe(expectedFloatOffset * 4);
      // Every std140 mat4 and vec4 aligns on a 16-byte boundary.
      expect(runningBytes % 16).toBe(0);
      expect(field.byteOffset).toBe(runningBytes);
      runningBytes += field.byteSize;
    }
    expect(runningBytes).toBe(FRAME_UNIFORMS_BYTES);
    expect(runningBytes / 4).toBe(FRAME_UNIFORM_FLOATS);
  });

  it('writes a finite 560-byte FrameUniforms buffer with and without a RingSpec', () => {
    const writer = new WebGl2UniformWriter();
    const view = emptyViewState();
    view.yaw = 0.3;
    view.pitch = -0.1;
    view.h = 42;
    view.timeS = 18_000;

    const noRing = writer.write(view, null, 640, 360, 640, 360, 0, 0, NEUTRAL_SEASON_LOOK);
    expect(noRing.byteLength).toBe(FRAME_UNIFORMS_BYTES);
    for (let i = 0; i < noRing.length; i++) {
      expect(Number.isFinite(noRing[i])).toBe(true);
    }

    const { spec } = ringSpecFromName('kestrel');
    const withRing = writer.write(view, spec, 640, 360, 640, 360, 1, 0, NEUTRAL_SEASON_LOOK);
    expect(withRing[FRAME_UNIFORM_OFFSETS.ring]).toBe(Math.fround(spec.radiusM));
    expect(withRing[FRAME_UNIFORM_OFFSETS.viewport]).toBe(640);
    expect(withRing[FRAME_UNIFORM_OFFSETS.viewport + 1]).toBe(360);
    expect(withRing[FRAME_UNIFORM_OFFSETS.time + 2]).toBe(1);
    for (let i = 0; i < withRing.length; i++) {
      expect(Number.isFinite(withRing[i])).toBe(true);
    }
  });
});
