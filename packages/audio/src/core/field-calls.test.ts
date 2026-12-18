import { expect, it } from 'vitest';
import {
  NSVF_AUX_ACTIVE,
  NSVF_AUX_PANL,
  NSVF_AUX_TARGET,
} from '../dsp-wasm/noise-svf-simd/index.ts';
import { FieldCalls } from './field-calls.ts';

it.each([44100, 48000, 96000])(
  'leaves quiet gaps and keeps each phrase in place at %i Hz',
  (rate) => {
    const calls = new FieldCalls(rate);
    function simulate() {
      calls.reset(123, false);
      const i32 = new Int32Array(512);
      const f32 = new Float32Array(512);
      const notes: { time: number; pan: number }[] = [];
      let active = 0;
      let overlap = 0;
      for (let frame = 0; frame < rate * 60; frame += 128) {
        calls.insects(f32, 0, 128, 1, false);
        const left = (f32[NSVF_AUX_TARGET] ?? 0) > 1e-6;
        const right = (f32[NSVF_AUX_TARGET + 1] ?? 0) > 1e-6;
        if (left || right) active += 128;
        if (left && right) overlap++;
        calls.birds(i32, f32, 2, 128, 1, false, 1);
        if (i32[NSVF_AUX_ACTIVE + 2]) {
          notes.push({ time: frame / rate, pan: f32[NSVF_AUX_PANL + 2] ?? 0 });
          i32[NSVF_AUX_ACTIVE + 2] = 0;
        }
      }
      return { notes, active, overlap };
    }
    const result = simulate();
    expect(simulate()).toEqual(result);
    expect(result.overlap).toBe(0);
    expect(result.active / rate).toBeGreaterThan(1);
    expect(result.active / rate).toBeLessThan(15);
    expect(result.notes.length).toBeGreaterThan(6);
    expect(result.notes.length).toBeLessThan(30);
    let pairs = 0;
    for (const [i, note] of result.notes.entries()) {
      const prev = result.notes[i - 1];
      if (!prev) continue;
      const gap = note.time - prev.time;
      if (gap < 1) {
        expect(gap).toBeGreaterThanOrEqual(0.19);
        expect(note.pan).toBe(prev.pan);
        pairs++;
      } else expect(gap).toBeGreaterThanOrEqual(3.5);
    }
    expect(pairs).toBeGreaterThan(0);
  },
);
