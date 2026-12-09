// Unit, ring-seed palette, mono/mute, lifecycle, and @arcward/perfkit CPU budget tests
// for procedural UI cues and earned-moment stings (`docs/design/25-audio.md`, #1263).
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { createStingPlayer } from './player.ts';
import {
  emptyStingParams,
  formatStingCaption,
  ringPaletteFromSeed,
  STING_KINDS,
  sanitizeStingParams,
  stingCategory,
} from './types.ts';
import { renderStingToBuffers, StingVoice } from './voice.ts';

const RATE = 48_000;
const BLOCK = 128;

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

describe('audio/stings — procedural UI cues & ring-seeded earned stings (#1263)', () => {
  it('derives deterministic per-ring harmonic palettes and separates UI vs music categories', () => {
    const a = ringPaletteFromSeed(101n);
    const b = ringPaletteFromSeed(101n);
    const c = ringPaletteFromSeed(202n);
    expect(a).toEqual(b);
    expect(a.rootHz).toBeGreaterThanOrEqual(196);
    expect(a.rootHz).toBeLessThanOrEqual(335);
    expect(a.rootHz !== c.rootHz || a.modeName !== c.modeName).toBe(true);

    expect(stingCategory('ui-click')).toBe('ui');
    expect(stingCategory('survey-tick')).toBe('ui');
    expect(stingCategory('waypoint-lock')).toBe('ui');
    expect(stingCategory('discovery')).toBe('music');
    expect(stingCategory('dawn')).toBe('music');
    expect(stingCategory('arch-reveal')).toBe('music');

    expect(formatStingCaption('ui-click')).toBeNull();
    expect(formatStingCaption('discovery')?.label).toContain('Discovery');
    expect(formatStingCaption('dawn')?.label).toContain('Dawn');
    expect(formatStingCaption('arch-reveal')?.label).toContain('Arch');
  });

  it('renders finite, peak-bounded (<= 0.5), click-free audio across all 6 cue kinds with independent mute and mono collapse', () => {
    for (const kind of STING_KINDS) {
      const { left, right } = renderStingToBuffers(kind, RATE, emptyStingParams(), {
        seed: 77n,
        pan: 0.4,
        intensity: 0.8,
      });
      let peak = 0;
      for (let i = 0; i < left.length; i++) {
        const l = left[i] ?? 0;
        const r = right[i] ?? 0;
        expect(Number.isFinite(l) && Number.isFinite(r)).toBe(true);
        peak = Math.max(peak, Math.abs(l), Math.abs(r));
      }
      expect(peak).toBeGreaterThan(0.02);
      expect(peak).toBeLessThanOrEqual(0.5);
    }

    // Independent category mutes: uiGain=0 silences UI clicks without muting discovery stings.
    const mutedUi = renderStingToBuffers('ui-click', RATE, { uiGain: 0, musicGain: 1 });
    expect(rms(mutedUi.left)).toBe(0);
    expect(rms(mutedUi.right)).toBe(0);

    const activeDiscovery = renderStingToBuffers('discovery', RATE, { uiGain: 0, musicGain: 1 });
    expect(rms(activeDiscovery.left)).toBeGreaterThan(0.01);

    const mutedMusic = renderStingToBuffers('dawn', RATE, { uiGain: 1, musicGain: 0 });
    expect(rms(mutedMusic.left)).toBe(0);

    // Mono collapse is bit-identical even with hard pan.
    const mono = renderStingToBuffers('discovery', RATE, { mono: true }, { pan: 1, seed: 9 });
    for (let i = 0; i < mono.left.length; i++) {
      expect(mono.left[i]).toBe(mono.right[i]);
    }
  });

  it('meets < 0.10 ms per 128-frame stereo quantum CPU budget via measureBudget', async () => {
    const voice = new StingVoice(RATE, 42n);
    const params = emptyStingParams();
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const QUANTA = 200;

    const m = await measureBudget(
      () => {
        voice.trigger('discovery', { seed: 42n, pan: 0.2, intensity: 0.9 });
        for (let i = 0; i < QUANTA; i++) {
          voice.render(left, right, BLOCK, params);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const perQuantumNormMs = m.normalisedMs / QUANTA;
    console.info(
      `[stings audio bench] 128-frame stereo discovery raw=${(m.ms / QUANTA).toFixed(4)} ms normalised=${perQuantumNormMs.toFixed(4)} ms factor=${m.runnerFactor.toFixed(2)} (budget < 0.10 ms)`,
    );
    // Real budget: < 0.10 ms/quantum; CI guard 10x = 1.0 ms per AGENTS.md rule 9.
    expect(perQuantumNormMs).toBeLessThan(1.0);
  });

  it('caches default ui-click buffers, respects mute/captions, steals voices, and disposes cleanly', () => {
    const captions: unknown[] = [];
    const createdBuffers: { channels: Float32Array[] }[] = [];
    const createdSources: {
      buffer: unknown;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
      onended: (() => void) | null;
    }[] = [];
    const createdGains: {
      gain: { value: number };
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }[] = [];
    const ctx = {
      sampleRate: RATE,
      state: 'running',
      destination: {},
      createGain: vi.fn(() => {
        const g = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() };
        createdGains.push(g);
        return g;
      }),
      createBuffer: vi.fn((ch: number, len: number) => {
        const channels = Array.from({ length: ch }, () => new Float32Array(len));
        const buf = {
          channels,
          getChannelData: (idx: number) => channels[idx] as Float32Array,
        };
        createdBuffers.push(buf);
        return buf;
      }),
      createBufferSource: vi.fn(() => {
        const src = {
          buffer: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          onended: null as (() => void) | null,
        };
        createdSources.push(src);
        return src;
      }),
    } as unknown as BaseAudioContext;

    const player = createStingPlayer(ctx, {
      seed: 123n,
      onCaption: (ev) => captions.push(ev),
    });

    // Two default ui-clicks reuse the cached AudioBuffer (only 1 buffer allocated) and emit no caption spam.
    expect(player.play('ui-click')).toBe(true);
    expect(player.play('ui-click')).toBe(true);
    expect(createdBuffers).toHaveLength(1);
    expect(captions).toHaveLength(0);

    // Earned discovery sting emits WCAG caption and plays.
    expect(player.play('discovery')).toBe(true);
    expect(captions).toHaveLength(1);
    expect(captions[0]).toMatchObject({ kind: 'discovery', category: 'music' });

    // Muting music suppresses dawn sting without creating buffers or captions.
    player.setMusicGain(0);
    expect(player.play('dawn')).toBe(false);
    expect(captions).toHaveLength(1);

    // Concurrency cap steals oldest active source (>6 concurrent) AND disconnects its shotGain.
    for (let i = 0; i < 6; i++) player.play('survey-tick', { intensity: i / 6 });
    expect(createdSources[0]?.stop).toHaveBeenCalledTimes(1);
    // createdGains[0] is master output, createdGains[1] is the first ui-click's shotGain.
    expect(createdGains[1]?.disconnect).toHaveBeenCalledTimes(1);

    // If src.start() throws, player cleans up src + shotGain and returns false.
    const origFactory = ctx.createBufferSource;
    (ctx as unknown as { createBufferSource: ReturnType<typeof vi.fn> }).createBufferSource = vi.fn(
      () => {
        const failing = {
          buffer: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(() => {
            throw new Error('start failed');
          }),
          stop: vi.fn(),
          onended: null as (() => void) | null,
        };
        createdSources.push(failing);
        return failing;
      },
    );
    expect(player.play('ui-click')).toBe(false);
    expect(createdSources.at(-1)?.disconnect).toHaveBeenCalledTimes(1);
    expect(createdGains.at(-1)?.disconnect).toHaveBeenCalledTimes(1);
    (ctx as unknown as { createBufferSource: unknown }).createBufferSource = origFactory;

    // StingVoice.render clamps negative/oversized frames safely without clobbering buffers.
    const vBounds = new StingVoice(RATE, 7);
    const bL = new Float32Array([0.25, 0.25, 0.25, 0.25]);
    const bR = new Float32Array([0.25, 0.25, 0.25, 0.25]);
    vBounds.render(bL, bR, -1);
    expect(bL[0]).toBe(0.25);
    vBounds.render(bL, bR, 999);
    expect(bL[0]).toBe(0);

    // Dispose stops remaining sources and disconnects output idempotently.
    player.dispose();
    expect(player.disposed).toBe(true);
    expect(createdGains[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(player.play('ui-click')).toBe(false);
    player.dispose();
    expect(createdGains[0]?.disconnect).toHaveBeenCalledTimes(1);
  });

  it('guards createContext retries/throws, connect() cleanup, unknown trigger kinds, and muted partial resets', () => {
    // 1. Unavailable or throwing createContext is attempted once (no retry storm or unhandled throw).
    const nullFactory = vi.fn(() => null);
    const pNull = createStingPlayer(null, { createContext: nullFactory });
    expect(pNull.play('ui-click')).toBe(false);
    expect(pNull.play('ui-click')).toBe(false);
    expect(nullFactory).toHaveBeenCalledTimes(1);

    const throwingFactory = vi.fn(() => {
      throw new Error('blocked');
    });
    const pThrow = createStingPlayer(null, { createContext: throwingFactory });
    expect(() => pThrow.play('ui-click')).not.toThrow();
    expect(pThrow.play('ui-click')).toBe(false);
    expect(throwingFactory).toHaveBeenCalledTimes(1);

    // 2. A throwing shotGain.connect(out) disconnects both src and shotGain instead of leaking nodes.
    const failSrcs: { disconnect: ReturnType<typeof vi.fn> }[] = [];
    const failShotGains: { disconnect: ReturnType<typeof vi.fn> }[] = [];
    let gainCalls = 0;
    const ctxFailConnect = {
      sampleRate: RATE,
      state: 'running',
      destination: {},
      createGain: vi.fn(() => {
        gainCalls++;
        const isOutput = gainCalls === 1;
        const g = {
          gain: { value: 1 },
          connect: vi.fn(() => {
            if (!isOutput) throw new Error('connect failed');
          }),
          disconnect: vi.fn(),
        };
        if (!isOutput) failShotGains.push(g);
        return g;
      }),
      createBuffer: vi.fn((ch: number, len: number) => {
        const channels = Array.from({ length: ch }, () => new Float32Array(len));
        return { getChannelData: (idx: number) => channels[idx] as Float32Array };
      }),
      createBufferSource: vi.fn(() => {
        const src = {
          buffer: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          onended: null as (() => void) | null,
        };
        failSrcs.push(src);
        return src;
      }),
    } as unknown as BaseAudioContext;

    const pConnect = createStingPlayer(ctxFailConnect);
    expect(pConnect.play('ui-click')).toBe(false);
    expect(failSrcs[0]?.disconnect).toHaveBeenCalledTimes(1);
    expect(failShotGains[0]?.disconnect).toHaveBeenCalledTimes(1);
    pConnect.dispose();

    // 3. Unknown runtime kind returns 0 duration cleanly without NaN buffers.
    const vUnknown = new StingVoice(RATE, 11);
    expect(vUnknown.trigger('not-a-sting' as unknown as 'ui-click')).toBe(0);
    expect(vUnknown.activePartials).toBe(0);
    const empty = renderStingToBuffers('not-a-sting' as unknown as 'ui-click', RATE);
    expect(empty.left.length).toBe(0);
    expect(empty.right.length).toBe(0);

    // 4. Muting a playing voice resets active partials so later unmuting does not burst stale audio.
    const vMute = new StingVoice(RATE, 13);
    vMute.trigger('discovery', { seed: 13 });
    expect(vMute.activePartials).toBeGreaterThan(0);
    const outL = new Float32Array(BLOCK);
    const outR = new Float32Array(BLOCK);
    vMute.render(outL, outR, BLOCK, { musicGain: 0 });
    expect(vMute.activePartials).toBe(0);
    expect(rms(outL)).toBe(0);
    vMute.render(outL, outR, BLOCK, { musicGain: 1 });
    expect(rms(outL)).toBe(0);
    expect(rms(outR)).toBe(0);

    // 5. Throwing onCaption and non-thenable resume()/close() never abort sting playback or dispose (#2094).
    const startedSrc = vi.fn();
    const mockCtx = {
      state: 'suspended',
      sampleRate: RATE,
      destination: {},
      resume: vi.fn(() => undefined),
      close: vi.fn(() => undefined),
      createGain: vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() })),
      createBuffer: vi.fn((ch: number, len: number) => {
        const channels = Array.from({ length: ch }, () => new Float32Array(len));
        return { getChannelData: (idx: number) => channels[idx] as Float32Array };
      }),
      createBufferSource: vi.fn(() => ({
        buffer: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: startedSrc,
        stop: vi.fn(),
        onended: null,
      })),
    } as unknown as BaseAudioContext;
    const pCap = createStingPlayer(null, {
      createContext: () => mockCtx,
      onCaption() {
        throw new Error('caption ui crash');
      },
    });
    expect(pCap.play('discovery')).toBe(true);
    expect(startedSrc).toHaveBeenCalledTimes(1);
    expect(() => pCap.dispose()).not.toThrow();

    // 6. Nullish/array sanitizeStingParams, voice trigger/render/renderStingToBuffers, and player options/triggerOpts.
    expect(
      sanitizeStingParams(null as unknown as Partial<ReturnType<typeof emptyStingParams>>),
    ).toEqual(emptyStingParams());
    expect(
      sanitizeStingParams([] as unknown as Partial<ReturnType<typeof emptyStingParams>>),
    ).toEqual(emptyStingParams());
    expect(formatStingCaption('unknown' as unknown as 'ui-click')).toBeNull();

    const vNull = new StingVoice(RATE, 1);
    expect(() =>
      vNull.trigger('ui-click', null as unknown as Parameters<StingVoice['trigger']>[1]),
    ).not.toThrow();
    expect(() =>
      vNull.render(null as unknown as Float32Array, null as unknown as Float32Array, BLOCK),
    ).not.toThrow();
    expect(() =>
      renderStingToBuffers(
        'ui-click',
        RATE,
        null as unknown as Parameters<typeof renderStingToBuffers>[2],
        [] as unknown as Parameters<typeof renderStingToBuffers>[3],
      ),
    ).not.toThrow();

    const pNullOpts = createStingPlayer(
      mockCtx,
      null as unknown as Parameters<typeof createStingPlayer>[1],
    );
    expect(
      pNullOpts.play('ui-click', null as unknown as Parameters<typeof pNullOpts.play>[1]),
    ).toBe(true);
    pNullOpts.dispose();
  });
});
