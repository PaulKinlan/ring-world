import { MUSIC_MODES, musicProfileFromRing } from '@arcward/audio';
import { describe, expect, it } from 'vitest';
import {
  noteToStoneTone,
  STONE_TONE_MAX_HZ,
  STONE_TONE_MIN_HZ,
  type StoneScale,
  scalePitchClasses,
} from './note-to-tone.ts';

const DORIAN: StoneScale = { rootHz: 110, intervals: [0, 2, 3, 7, 9, 12, 14, 19] };
const mod12 = (n: number): number => ((n % 12) + 12) % 12;

/** A scale for each mode the game has, taken from real ring profiles. */
function realScales(): StoneScale[] {
  const seen = new Map<string, StoneScale>();
  for (const starClass of ['red', 'orange', 'yellow', 'white', 'binary']) {
    for (let seed = 1; seed <= 4; seed++) {
      const p = musicProfileFromRing({ seed, starClass });
      seen.set(`${p.modeName}:${seed}`, p);
    }
  }
  expect(new Set([...seen.keys()].map((k) => k.split(':')[0])).size).toBe(MUSIC_MODES.length);
  return [...seen.values()];
}

describe('noteToStoneTone', () => {
  it('maps every MIDI note to a tone in the scale, on every kind of ring', () => {
    for (const scale of realScales()) {
      const pcs = scalePitchClasses(scale.intervals);
      for (let note = 0; note <= 127; note++) {
        const tone = noteToStoneTone(note, scale);
        expect(pcs, `note ${note}`).toContain(mod12(tone.semitones));
        expect(pcs[tone.degree]).toBe(mod12(tone.semitones));
        expect(tone.hz).toBeGreaterThanOrEqual(STONE_TONE_MIN_HZ);
        expect(tone.hz).toBeLessThanOrEqual(STONE_TONE_MAX_HZ);
        // The pitch is the ring's tonic moved by that many semitones, in some octave.
        const octaves = Math.log2(tone.hz / scale.rootHz) - tone.semitones / 12;
        expect(Math.abs(octaves - Math.round(octaves))).toBeLessThan(1e-9);
      }
    }
  });

  it('plays the tonic, an octave above the music root, on middle C', () => {
    expect(noteToStoneTone(60, DORIAN)).toEqual({ hz: 220, semitones: 0, degree: 0 });
    expect(noteToStoneTone(72, DORIAN).hz).toBeCloseTo(440, 9);
    expect(noteToStoneTone(48, DORIAN).hz).toBeCloseTo(110, 9);
  });

  it('leaves keys already in the scale alone and snaps the others to the nearest', () => {
    // Dorian here: 0 2 3 7 9 within the octave.
    const semis = (note: number): number => noteToStoneTone(note, DORIAN).semitones;
    expect([60, 62, 63, 67, 69].map(semis)).toEqual([0, 2, 3, 7, 9]);
    expect(semis(61)).toBe(0); // tie between 0 and 2: the lower
    expect(semis(64)).toBe(3);
    expect(semis(65)).toBe(3); // tie between 3 and 7: the lower
    expect(semis(66)).toBe(7);
    expect(semis(68)).toBe(7); // tie between 7 and 9
    expect(semis(70)).toBe(9);
    expect(semis(71)).toBe(12); // nearer the next tonic than 9
    expect(noteToStoneTone(71, DORIAN).degree).toBe(0);
  });

  it('never goes down as the keys go up, within the unfolded range', () => {
    let last = 0;
    for (let note = 43; note <= 96; note++) {
      const hz = noteToStoneTone(note, DORIAN).hz;
      expect(hz).toBeGreaterThanOrEqual(last);
      last = hz;
    }
  });

  it('repeats every octave', () => {
    for (let note = 48; note < 60; note++) {
      const a = noteToStoneTone(note, DORIAN);
      const b = noteToStoneTone(note + 12, DORIAN);
      expect(b.hz).toBeCloseTo(a.hz * 2, 9);
      expect(b.degree).toBe(a.degree);
    }
  });

  it('folds the far ends of the keyboard back into hearing', () => {
    expect(noteToStoneTone(0, DORIAN).hz).toBeGreaterThanOrEqual(STONE_TONE_MIN_HZ);
    expect(noteToStoneTone(127, { rootHz: 220, intervals: [0, 7] }).hz).toBeLessThanOrEqual(
      STONE_TONE_MAX_HZ,
    );
  });

  it('never throws on bad input', () => {
    expect(noteToStoneTone(Number.NaN, DORIAN)).toEqual(noteToStoneTone(60, DORIAN));
    expect(noteToStoneTone(60.4, DORIAN)).toEqual(noteToStoneTone(60, DORIAN));
    expect(noteToStoneTone(999, DORIAN)).toEqual(noteToStoneTone(127, DORIAN));
    expect(noteToStoneTone(60, null).semitones).toBe(0);
    expect(noteToStoneTone(64, { rootHz: Number.NaN, intervals: [] }).semitones).toBe(0);
    const odd = noteToStoneTone(62, {
      rootHz: -5,
      intervals: [Number.NaN, 2.2, -10] as number[],
    });
    expect(odd.semitones).toBe(2);
    expect(Number.isFinite(odd.hz)).toBe(true);
  });
});

describe('scalePitchClasses', () => {
  it('folds intervals into one octave, sorted, with the tonic', () => {
    expect(scalePitchClasses([0, 7, 12, 14, 19, 24, 26, 31])).toEqual([0, 2, 7]);
    expect(scalePitchClasses([4, 2])).toEqual([0, 2, 4]);
    expect(scalePitchClasses(undefined)).toEqual([0]);
  });
});
