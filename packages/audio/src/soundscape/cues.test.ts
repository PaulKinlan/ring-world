import { describe, expect, it } from 'vitest';
import {
  createSoundscapeCueTracker,
  cueDirectionFromPan,
  evaluateSoundscapeCues,
  SOUNDSCAPE_CUE_COOLDOWN_MS,
} from './cues.ts';
import { emptySoundscapeParams } from './params.ts';

describe('soundscape semantic cues', () => {
  it('maps stereo pan into left, center, and right directional indicators', () => {
    expect(cueDirectionFromPan(-0.8)).toBe('left');
    expect(cueDirectionFromPan(-0.21)).toBe('left');
    expect(cueDirectionFromPan(-0.19)).toBe('center');
    expect(cueDirectionFromPan(0)).toBe('center');
    expect(cueDirectionFromPan(0.19)).toBe('center');
    expect(cueDirectionFromPan(0.21)).toBe('right');
    expect(cueDirectionFromPan(1)).toBe('right');
    expect(cueDirectionFromPan(Number.NaN)).toBe('center');
  });

  it('prevents boundary chatter with hysteresis enter/exit thresholds and >= 2.5s cooldowns', () => {
    const tracker = createSoundscapeCueTracker();
    const p = emptySoundscapeParams();

    // First entry above rim threshold triggers once with right direction.
    const entered = evaluateSoundscapeCues(
      tracker,
      { ...p, rimProximity: 0.45, rimPan: 0.75 },
      1000,
    );
    expect(entered).toHaveLength(1);
    expect(entered[0]).toMatchObject({
      kind: 'rim-shear',
      direction: 'right',
      tsMs: 1000,
    });

    // Jitter around enter/middle band above exit threshold produces zero duplicate events.
    for (const rimProximity of [0.22, 0.4, 0.19, 0.55, 0.31]) {
      expect(
        evaluateSoundscapeCues(tracker, { ...p, rimProximity, rimPan: 0.75 }, 5000),
      ).toHaveLength(0);
    }

    // Exit below lower hysteresis threshold then immediately re-enter before cooldown -> still suppressed.
    expect(evaluateSoundscapeCues(tracker, { ...p, rimProximity: 0.05 }, 2000)).toHaveLength(0);
    expect(
      evaluateSoundscapeCues(
        tracker,
        { ...p, rimProximity: 0.5, rimPan: -0.6 },
        1000 + SOUNDSCAPE_CUE_COOLDOWN_MS - 100,
      ),
    ).toHaveLength(0);

    // Re-enter after cooldown elapses emits updated direction cleanly.
    const reentered = evaluateSoundscapeCues(
      tracker,
      { ...p, rimProximity: 0.5, rimPan: -0.6 },
      1000 + SOUNDSCAPE_CUE_COOLDOWN_MS + 100,
    );
    expect(reentered).toHaveLength(1);
    expect(reentered[0]).toMatchObject({
      kind: 'rim-shear',
      direction: 'left',
    });
  });

  it('still emits accessible cues when audio gains are muted and suppresses airborne cues in vacuum', () => {
    const tracker = createSoundscapeCueTracker();
    const mutedDay = {
      ...emptySoundscapeParams(),
      windGain: 0,
      waterGain: 0,
      rimGain: 0,
      caveGain: 0,
      enclosure: 0.8,
      dripActivity: 0.7,
      daylight: 0.1,
    };
    const events = evaluateSoundscapeCues(tracker, mutedDay, 4000);
    const kinds = new Set(events.map((e) => e.kind));
    expect(kinds.has('cave-reverb')).toBe(true);
    expect(kinds.has('cave-drips')).toBe(true);
    expect(kinds.has('shadow-hush')).toBe(true);

    // Vacuum / submerged disables airborne cues cleanly.
    const vacTracker = createSoundscapeCueTracker();
    expect(
      evaluateSoundscapeCues(
        vacTracker,
        { ...mutedDay, airDensity: 0, rimProximity: 1, highAltitude: 1 },
        4000,
      ),
    ).toHaveLength(0);
  });
});
