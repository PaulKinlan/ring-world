import { ringPulseTiming } from '@arcward/render';
import { describe, expect, it } from 'vitest';
import { lightLapWords, pulseLines, speedWords } from './words.ts';

const C = 299_792_458;

describe('ring pulse words', () => {
  it('says a lap of light in seconds, then minutes', () => {
    expect(lightLapWords(0.108)).toBe('0.11 seconds');
    expect(lightLapWords(1)).toBe('1 second');
    expect(lightLapWords(39)).toBe('39 seconds');
    expect(lightLapWords(3207)).toBe('53 minutes');
  });

  it('says when the trip is not at its true speed', () => {
    expect(speedWords({ realS: 39, playS: 39 })).toBe('Shown at its true speed.');
    expect(speedWords({ realS: 0.25, playS: 30 })).toBe('Slowed 120 times so you can watch.');
    expect(speedWords({ realS: 3000, playS: 60 })).toBe('Sped up 50 times so you can watch.');
  });

  it.each([3.1e7, C * 39, 9.6e11])('never shows two captions at once (%d m round)', (round) => {
    const timing = ringPulseTiming(round);
    if (!timing) throw new Error('no timing');
    const lines = pulseLines(timing, round / (2 * Math.PI));
    for (let i = 1; i < lines.length; i++) {
      const before = lines[i - 1];
      expect(before && before.atS + before.forS).toBeLessThanOrEqual(lines[i]?.atS ?? 0);
    }
  });
});
