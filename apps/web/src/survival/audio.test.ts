import {
  emptySurvivalAudioParams,
  formatSurvivalCue,
  type StartSurvivalAudioOptions,
  type SurvivalAudioHandle,
  type SurvivalAudioParams,
  type SurvivalCueKind,
} from '@arcward/audio';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { AUDIO_A11Y_CHANGE_EVENT, AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import { createSurvivalAudioBridge, SURVIVAL_AUDIO_CUE_EVENT } from './audio.ts';

function makeMockAudioHandle() {
  const created: Array<{
    seed: bigint | number | undefined;
    opts: StartSurvivalAudioOptions;
    activeHistory: boolean[];
    volumes: number[];
    paramsHistory: Partial<SurvivalAudioParams>[];
    cues: Array<{ kind: SurvivalCueKind; pan?: number; gain?: number }>;
    stopped: boolean;
  }> = [];

  const createAudio = (_spec: unknown, opts: StartSurvivalAudioOptions): SurvivalAudioHandle => {
    let active = opts.active ?? true;
    const record = {
      seed: opts.seed,
      opts,
      activeHistory: [active],
      volumes: [opts.volume ?? 0.55],
      paramsHistory: [] as Partial<SurvivalAudioParams>[],
      cues: [] as Array<{ kind: SurvivalCueKind; pan?: number; gain?: number }>,
      stopped: false,
    };
    created.push(record);

    return {
      ready: Promise.resolve(),
      output: null,
      underruns: null,
      get active() {
        return active && !record.stopped;
      },
      setActive(next: boolean) {
        active = next;
        record.activeHistory.push(next);
      },
      setVolume(v: number) {
        record.volumes.push(v);
      },
      setParams(patch: Readonly<Partial<SurvivalAudioParams>>) {
        record.paramsHistory.push({ ...patch });
      },
      triggerCue(kind: SurvivalCueKind, pan = 0, gain = 0.85) {
        active = true;
        record.cues.push({ kind, pan, gain });
        opts.onCue?.(formatSurvivalCue(kind, pan));
      },
      stats: async () => ({
        blocks: 0,
        activeTriggers: 0,
        totalTriggers: record.cues.length,
        underruns: null,
      }),
      stop() {
        record.stopped = true;
      },
    };
  };

  return { created, createAudio };
}

describe('survival/audio (#1819)', () => {
  it('stays dormant on idle surface air & hard vacuum, activates on shelter/stress/pressurization, and emits WCAG captions', () => {
    const doc = new EventTarget() as unknown as Document;
    const win = new EventTarget() as unknown as Window;
    const { created, createAudio } = makeMockAudioHandle();
    const spec = ringSpecFromName('amber-arc').spec;

    const captions: Array<Record<string, unknown>> = [];
    const cueEvents: Array<Record<string, unknown>> = [];
    doc.addEventListener(AUDIO_CAPTIONS_CUE_EVENT, (ev) => {
      captions.push((ev as CustomEvent<Record<string, unknown>>).detail);
    });
    doc.addEventListener(SURVIVAL_AUDIO_CUE_EVENT, (ev) => {
      cueEvents.push((ev as CustomEvent<Record<string, unknown>>).detail);
    });

    const bridge = createSurvivalAudioBridge({
      spec,
      doc,
      win,
      enableAudio: true,
      storage: null,
      createAudio,
    });

    // Before user gesture: strictly 0 AudioWorklet handles created.
    bridge.sync({
      airDensity: 1.2,
      pressurized: false,
      sheltered: true,
      warmth: 85,
      oxygen: 100,
      exertion: 0,
      nowMs: 1_000,
    });
    expect(created).toHaveLength(0);

    // Unlock gesture outdoors while comfortable/unpressurized -> still dormant (0 nodes)!
    bridge.sync({
      airDensity: 1.2,
      pressurized: false,
      sheltered: false,
      warmth: 85,
      oxygen: 100,
      exertion: 0,
      nowMs: 2_000,
    });
    bridge.unlock();
    expect(created).toHaveLength(0);

    // Enter hard unpressurized vacuum -> remains strictly dormant & suppresses external cues.
    bridge.sync({
      airDensity: 0,
      pressurized: false,
      sheltered: true,
      warmth: 80,
      oxygen: 100,
      exertion: 0,
      nowMs: 3_000,
    });
    expect(created).toHaveLength(0);
    expect(captions).toHaveLength(0);

    // Seal pressurized suit in vacuum -> wakes worklet + fires pressurize cue + WCAG caption!
    bridge.sync({
      airDensity: 0,
      pressurized: true,
      sheltered: false,
      warmth: 75,
      oxygen: 95,
      exertion: 0.7,
      nowMs: 4_000,
    });
    expect(created).toHaveLength(1);
    expect(created[0]?.cues.map((c) => c.kind)).toContain('pressurize');
    expect(captions.some((c) => c.kind === 'pressurize' && c.label === 'Suit pressurized')).toBe(
      true,
    );
    expect(cueEvents.some((c) => c.kind === 'pressurize')).toBe(true);

    // Return to breathable shelter -> emits shelter-warmth cue & sets shelterEnclosure = 1.
    const shelterParams = bridge.sync({
      airDensity: 1.1,
      pressurized: false,
      sheltered: true,
      warmth: 70,
      oxygen: 100,
      exertion: 0.1,
      nowMs: 14_000,
    });
    expect(shelterParams.shelterEnclosure).toBe(1);
    expect(created[0]?.cues.map((c) => c.kind)).toEqual(
      expect.arrayContaining(['depressurize', 'shelter-warmth', 'stamina-recover']),
    );

    // Dropping back to calm comfortable outdoors suspends worklet gain cleanly via setActive(false).
    bridge.sync({
      airDensity: 1.2,
      pressurized: false,
      sheltered: false,
      warmth: 85,
      oxygen: 100,
      exertion: 0,
      nowMs: 24_000,
    });
    expect(created[0]?.activeHistory.at(-1)).toBe(false);

    // Cold stress awakens heartbeat & fires hypothermia chime once within cooldown.
    bridge.sync({
      airDensity: 1.2,
      pressurized: false,
      sheltered: false,
      warmth: 20,
      oxygen: 100,
      exertion: 0.2,
      chilled: true,
      nowMs: 25_000,
    });
    expect(created[0]?.activeHistory.at(-1)).toBe(true);
    expect(created[0]?.cues.filter((c) => c.kind === 'hypothermia-chime')).toHaveLength(1);

    // Ring swap tears down cleanly & re-creates with new ring seed on next active state.
    const nextSpec = ringSpecFromName('cobalt-arch').spec;
    bridge.onRingSwap(nextSpec);
    expect(created[0]?.stopped).toBe(true);

    bridge.sync({
      airDensity: 1.1,
      pressurized: false,
      sheltered: true,
      warmth: 80,
      oxygen: 100,
      exertion: 0,
      nowMs: 30_000,
    });
    expect(created).toHaveLength(2);
    expect(created[1]?.seed).toBe(nextSpec.seed);

    bridge.stop();
    expect(created[1]?.stopped).toBe(true);
  });

  it('respects arcward.a11y.v1 mute/effectsGain & monoAudio and sanitizes non-finite inputs', () => {
    const doc = new EventTarget() as unknown as Document;
    const win = new EventTarget() as unknown as Window;
    const { created, createAudio } = makeMockAudioHandle();

    const bridge = createSurvivalAudioBridge({
      spec: ringSpecFromName('amber-arc').spec,
      doc,
      win,
      enableAudio: true,
      storage: {
        getItem: () => JSON.stringify({ monoAudio: true, effectsGain: 0.5 }),
      },
      createAudio,
    });

    bridge.unlock();
    const sanitized = bridge.sync({
      airDensity: Number.NaN,
      pressurized: true,
      sheltered: true,
      warmth: Number.POSITIVE_INFINITY,
      oxygen: Number.NaN,
      exertion: Number.NaN,
      nowMs: 1000,
    });
    const defaults = emptySurvivalAudioParams();
    expect(sanitized.airDensity).toBe(defaults.airDensity);
    expect(sanitized.warmth).toBe(defaults.warmth);
    expect(sanitized.oxygen).toBe(defaults.oxygen);
    expect(sanitized.exertion).toBe(0);
    expect(sanitized.mono).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]?.volumes[0]).toBeCloseTo(0.275, 5);

    // Muting effectsGain to 0 drops active handle off without crashing & still emits captions.
    const captions: unknown[] = [];
    doc.addEventListener(AUDIO_CAPTIONS_CUE_EVENT, (ev) => {
      captions.push((ev as CustomEvent).detail);
    });
    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: false, effectsGain: 0 },
      }),
    );
    expect(created[0]?.volumes.at(-1)).toBe(0);
    expect(created[0]?.activeHistory.at(-1)).toBe(false);

    bridge.triggerActionCue('visor-seal');
    expect(captions).toHaveLength(1);

    bridge.stop();
  });

  it('allows internal suit cues in vacuum, isolates throwing hooks/listeners, and stays inert after stop()', () => {
    const doc = new EventTarget() as unknown as Document;
    const win = new EventTarget() as unknown as Window;
    const captions: Array<Record<string, unknown>> = [];
    doc.addEventListener(AUDIO_CAPTIONS_CUE_EVENT, (ev) => {
      captions.push((ev as CustomEvent<Record<string, unknown>>).detail);
    });
    const origDispatch = doc.dispatchEvent.bind(doc);
    doc.dispatchEvent = (ev: Event) => {
      origDispatch(ev);
      if (ev.type === AUDIO_CAPTIONS_CUE_EVENT) {
        throw new Error('caption subscriber boom');
      }
      return true;
    };

    // Throwing createAudio does not wedge or throw out of sync/triggerActionCue.
    const bridge = createSurvivalAudioBridge({
      spec: ringSpecFromName('amber-arc').spec,
      doc,
      win,
      enableAudio: true,
      storage: null,
      createAudio: () => {
        throw new Error('worklet unavailable');
      },
    });
    bridge.unlock();
    bridge.sync({
      airDensity: 0,
      pressurized: false,
      sheltered: false,
      warmth: 75,
      oxygen: 100,
      exertion: 0,
      nowMs: 1_000,
    });
    // Internal visor seal cue succeeds in vacuum unpressurized while external shelter warmth does not.
    bridge.triggerActionCue('visor-seal');
    bridge.triggerActionCue('shelter-warmth');
    expect(captions.map((c) => c.kind)).toEqual(['visor-seal']);

    // Clock rewind must not cause stale cooldown lockout.
    bridge.stop();
    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: true, effectsGain: 1 },
      }),
    );
    bridge.triggerActionCue('visor-seal');
    expect(captions).toHaveLength(1);
  });
});
