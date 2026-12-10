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

  it('emits directional waterfall, living-world chorus, canyon echo, and craft slipstream cues with cave priority (#1132)', () => {
    const tracker = createSoundscapeCueTracker();
    const events = evaluateSoundscapeCues(
      tracker,
      {
        ...emptySoundscapeParams(),
        waterfallProximity: 0.75,
        waterfallPan: -0.8,
        biomeChorus: 0.7,
        cliffEcho: 0.75,
        craftAirspeed: 0.6,
        waterGain: 0,
        biomeGain: 0,
        windGain: 0,
      },
      2_000,
    );
    const byKind = new Map(events.map((e) => [e.kind, e]));
    expect(byKind.get('waterfall-roar')).toMatchObject({
      label: 'Waterfall cascading',
      direction: 'left',
    });
    expect(byKind.get('biome-chorus')).toMatchObject({
      label: 'Living canopy & chorus',
      direction: 'center',
    });
    expect(byKind.get('cliff-echo')).toMatchObject({
      label: 'Canyon echo',
      direction: 'center',
    });
    expect(byKind.get('craft-slipstream')).toMatchObject({
      label: 'High-speed slipstream',
      direction: 'center',
    });

    // Inside a deep enclosed cave, cave-reverb takes priority over open-air cliff-echo.
    const caveTracker = createSoundscapeCueTracker();
    const caveEvents = evaluateSoundscapeCues(
      caveTracker,
      { ...emptySoundscapeParams(), enclosure: 0.9, cliffEcho: 0.9 },
      2_000,
    );
    const caveKinds = new Set(caveEvents.map((e) => e.kind));
    expect(caveKinds.has('cave-reverb')).toBe(true);
    expect(caveKinds.has('cliff-echo')).toBe(false);

    // Inside a Builders' Hall, builders-hall emits and suppresses open-air cliff-echo (#1555).
    const hallTracker = createSoundscapeCueTracker();
    const hallEvents = evaluateSoundscapeCues(
      hallTracker,
      { ...emptySoundscapeParams(), hallResonance: 0.85, cliffEcho: 0.9, caveGain: 0 },
      2_000,
    );
    const hallByKind = new Map(hallEvents.map((e) => [e.kind, e]));
    expect(hallByKind.get('builders-hall')).toMatchObject({
      label: "Builders' hall resonance",
      direction: 'center',
    });
    expect(hallByKind.has('cliff-echo')).toBe(false);
  });

  it('handles backward clock jumps and nullish inputs in evaluateSoundscapeCues (#2094)', () => {
    expect(evaluateSoundscapeCues(null as never, emptySoundscapeParams(), 1_000)).toEqual([]);
    const tracker = createSoundscapeCueTracker();
    const active = { ...emptySoundscapeParams(), rimProximity: 0.7 };
    const quiet = { ...emptySoundscapeParams(), rimProximity: 0 };

    expect(evaluateSoundscapeCues(tracker, active, 10_000)).toHaveLength(1);
    expect(evaluateSoundscapeCues(tracker, quiet, 10_200)).toHaveLength(0);
    // Clock rewinds below 10_000 -> cue must still emit cleanly instead of stalling until t >= 12_500.
    expect(evaluateSoundscapeCues(tracker, active, 500)).toHaveLength(1);
  });

  it('suppresses phantom water-rush captions in dry vacuum while keeping underwater conduction and guarding Infinity/malformed inputs', () => {
    const dryVacTracker = createSoundscapeCueTracker();
    expect(
      evaluateSoundscapeCues(
        dryVacTracker,
        { ...emptySoundscapeParams(), airDensity: 0, submerged: 0, waterProximity: 0.9 },
        1_000,
      ),
    ).toHaveLength(0);

    // Submerged water conduction still emits water-rush even without air above.
    const subVacTracker = createSoundscapeCueTracker();
    const subEvents = evaluateSoundscapeCues(
      subVacTracker,
      { ...emptySoundscapeParams(), airDensity: 0, submerged: 0.8, waterProximity: 0.9 },
      1_000,
    );
    expect(subEvents.map((e) => e.kind)).toEqual(['water-rush']);

    // Poisoned +Infinity fields never emit phantom cues.
    const infTracker = createSoundscapeCueTracker();
    expect(
      evaluateSoundscapeCues(
        infTracker,
        {
          ...emptySoundscapeParams(),
          rimProximity: Number.POSITIVE_INFINITY,
          enclosure: Number.POSITIVE_INFINITY,
          dripActivity: Number.POSITIVE_INFINITY,
          waterProximity: Number.POSITIVE_INFINITY,
          waterfallProximity: Number.POSITIVE_INFINITY,
          craftAirspeed: Number.POSITIVE_INFINITY,
        },
        1_000,
      ),
    ).toHaveLength(0);

    // Malformed tracker or array params fail closed, and corrupted NaN lastEmittedMs self-heals.
    expect(evaluateSoundscapeCues({} as never, emptySoundscapeParams(), 1_000)).toEqual([]);
    expect(evaluateSoundscapeCues([] as never, emptySoundscapeParams(), 1_000)).toEqual([]);
    expect(evaluateSoundscapeCues(infTracker, [] as never, 1_000)).toEqual([]);

    const nanTracker = createSoundscapeCueTracker();
    nanTracker.lastEmittedMs['rim-shear'] = Number.NaN;
    const healed = evaluateSoundscapeCues(
      nanTracker,
      { ...emptySoundscapeParams(), rimProximity: 0.8 },
      2_000,
    );
    expect(healed.map((e) => e.kind)).toContain('rim-shear');
  });
});
