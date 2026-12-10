import { describe, expect, it } from 'vitest';
import { emptySoundscapeParams } from '../soundscape/params.ts';
import {
  createSoundscapeBuffer,
  readSoundscapeParams,
  readSoundscapeSeq,
  writeSoundscapeParams,
} from '../soundscape/shared.ts';
import { createFaunaCueTracker, evaluateFaunaCues } from './cues.ts';
import { emptyFaunaAudioParams } from './types.ts';

describe('fauna cues & soundscape seqlock safety', () => {
  it('prevents NaN faunaDensity from suppressing dawn-chorus and self-heals corrupted lastEmittedMs', () => {
    const tracker = createFaunaCueTracker();
    const events = evaluateFaunaCues(
      tracker,
      {
        ...emptyFaunaAudioParams(),
        dawnDuskFactor: 0.9,
        birdActivity: 0.8,
        faunaDensity: Number.NaN,
      },
      1_000,
    );
    expect(events.map((e) => e.kind)).toContain('dawn-chorus');

    // Corrupted NaN lastEmittedMs recovers cleanly instead of permanently silencing cues.
    const healedTracker = createFaunaCueTracker();
    healedTracker.lastEmittedMs['bird-chorus'] = Number.NaN;
    const healed = evaluateFaunaCues(
      healedTracker,
      { ...emptyFaunaAudioParams(), birdActivity: 0.9 },
      2_000,
    );
    expect(healed.map((e) => e.kind)).toContain('bird-chorus');

    // Malformed tracker, array params, or non-array out fail closed.
    expect(evaluateFaunaCues({} as never, emptyFaunaAudioParams(), 1_000)).toEqual([]);
    expect(evaluateFaunaCues([] as never, emptyFaunaAudioParams(), 1_000)).toEqual([]);
    expect(evaluateFaunaCues(healedTracker, [] as never, 1_000, {} as never)).toEqual([]);
  });

  it('guards truncated SoundscapeViews and caps huge maxTries on contended seqlock buffers', () => {
    const shortViews = {
      buffer: new ArrayBuffer(0),
      i32: new Int32Array(0),
      f32: new Float32Array(0),
    };
    const out = emptySoundscapeParams();
    expect(readSoundscapeSeq(shortViews)).toBe(0);
    expect(() => writeSoundscapeParams(shortViews, out)).not.toThrow();
    expect(readSoundscapeParams(shortViews, out)).toBe(false);

    const { views } = createSoundscapeBuffer();
    views.i32[0] = 1;
    expect(readSoundscapeParams(views, out, 1e9)).toBe(false);
  });
});
