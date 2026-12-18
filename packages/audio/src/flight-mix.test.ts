import { expect, it } from 'vitest';
import { SoaringWindEngine } from './soaring-wind/engine.ts';
import { emptySoundscapeParams } from './soundscape/params.ts';
import { SoundscapeVoice } from './soundscape/voice.ts';
import { TraversalAudioEngine } from './traversal-audio/engine.ts';

// Match the web director's clear-air free flight mix, with no mounted engine or weather.
function cruiseRms(speedMps: number) {
  const sr = 48000;
  const seed = 8765;
  const p = emptySoundscapeParams();
  const bed = new SoundscapeVoice(sr, seed, p);
  const motion = new TraversalAudioEngine(sr, {
    mode: 'fly',
    grounded: false,
    gain: 0.25,
    speedMps,
  });
  const wind = new SoaringWindEngine(sr, {
    seed,
    gain: 0.16,
    airspeedMps: speedMps,
    altitudeM: 150,
  });
  const left = new Float32Array(128);
  const right = new Float32Array(128);
  const mix = new Float32Array(128);
  let power = 0;
  for (let block = 0; block < 500; block++) {
    bed.render(left, right, 128, 150, speedMps, p);
    for (let i = 0; i < 128; i++) mix[i] = (left[i] ?? 0) * 0.18 * 0.6;
    motion.processBlock(left, right);
    for (let i = 0; i < 128; i++) mix[i] = (mix[i] ?? 0) + (left[i] ?? 0);
    wind.render(left, right);
    // Ignore ramp-in and measure a full second of level flight.
    if (block >= 125) for (let i = 0; i < 128; i++) power += ((mix[i] ?? 0) + (left[i] ?? 0)) ** 2;
  }
  return Math.sqrt(power / sr);
}

it('keeps the combined rush subdued while preserving a clear speed cue', () => {
  const cruise = cruiseRms(80);
  const fast = cruiseRms(350);
  expect(cruise).toBeGreaterThan(0.001);
  expect(cruise).toBeLessThan(0.008);
  expect(fast).toBeGreaterThan(cruise * 1.3);
  expect(fast).toBeLessThan(0.016);
});
