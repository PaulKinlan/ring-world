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

    // Enter hard unpressurized vacuum -> remains strictly dormant & suppresses external cues,
    // even under severe cold/hypoxia stress.
    bridge.sync({
      airDensity: 0,
      pressurized: false,
      sheltered: true,
      warmth: 5,
      oxygen: 5,
      exertion: 0.9,
      chilled: true,
      hypoxic: true,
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

  it('recovers from throwing createAudio, backward clock jumps, nullish sync inputs, and throwing teardown (#2113)', () => {
    const doc = new EventTarget() as unknown as Document;
    const win = new EventTarget() as unknown as Window;
    const { created, createAudio } = makeMockAudioHandle();
    const spec = ringSpecFromName('amber-arc').spec;

    let failRemaining = 2;
    const captions: Array<Record<string, unknown>> = [];
    doc.addEventListener(AUDIO_CAPTIONS_CUE_EVENT, (ev) => {
      captions.push((ev as CustomEvent<Record<string, unknown>>).detail);
    });

    const bridge = createSurvivalAudioBridge({
      spec,
      doc,
      win,
      enableAudio: true,
      storage: null,
      createAudio: (s, opts) => {
        if (failRemaining > 0) {
          failRemaining--;
          throw new Error('AudioWorklet init transient error');
        }
        return createAudio(s, opts);
      },
    });

    bridge.unlock();
    // Baseline sync with nullish input must not throw.
    expect(() => bridge.sync(null as unknown as Parameters<typeof bridge.sync>[0])).not.toThrow();

    // First active transition triggers throwing createAudio -> must reset audioStarted so next attempt recovers.
    bridge.sync({
      airDensity: 1.2,
      pressurized: false,
      sheltered: false,
      warmth: 85,
      oxygen: 100,
      exertion: 0,
      nowMs: 10_000,
    });
    bridge.sync({
      airDensity: 1.2,
      pressurized: true,
      sheltered: false,
      warmth: 85,
      oxygen: 100,
      exertion: 0,
      nowMs: 20_000,
    });
    expect(created).toHaveLength(0);
    expect(bridge.isStarted()).toBe(false);

    // Next sync recovers cleanly and creates the audio handle.
    bridge.sync({
      airDensity: 1.2,
      pressurized: false,
      sheltered: false,
      warmth: 85,
      oxygen: 100,
      exertion: 0,
      nowMs: 25_000,
    });
    // Backward clock jump (nowMs < prevAt = 20_000) must NOT lock out 'pressurize' cue!
    bridge.sync({
      airDensity: 1.2,
      pressurized: true,
      sheltered: false,
      warmth: 85,
      oxygen: 100,
      exertion: 0,
      nowMs: 5_000,
    });
    expect(created).toHaveLength(1);
    expect(created[0]?.cues.filter((c) => c.kind === 'pressurize')).toHaveLength(1);
    expect(captions.filter((c) => c.kind === 'pressurize').length).toBeGreaterThanOrEqual(2);

    // Throwing win.removeEventListener during stop() must not skip audio handle teardown.
    const throwingWin = {
      addEventListener() {},
      removeEventListener() {
        throw new Error('removeEventListener failed');
      },
    } as unknown as Window;
    const { created: created2, createAudio: createAudio2 } = makeMockAudioHandle();
    const bridge2 = createSurvivalAudioBridge({
      spec,
      doc,
      win: throwingWin,
      enableAudio: true,
      storage: null,
      createAudio: createAudio2,
    });
    bridge2.unlock();
    bridge2.sync({
      airDensity: 1.2,
      pressurized: true,
      sheltered: false,
      warmth: 80,
      oxygen: 100,
      exertion: 0,
      nowMs: 1_000,
    });
    expect(created2).toHaveLength(1);
    expect(() => bridge2.stop()).not.toThrow();
    expect(created2[0]?.stopped).toBe(true);

    // Nullish/array bridge options never throw during creation or stop().
    const nullOptsBridge = createSurvivalAudioBridge(
      null as unknown as Parameters<typeof createSurvivalAudioBridge>[0],
    );
    expect(() => nullOptsBridge.stop()).not.toThrow();

    bridge.stop();
  });
});
