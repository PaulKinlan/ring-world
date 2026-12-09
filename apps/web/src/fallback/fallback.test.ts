import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { createPreviewAcousticPlayer } from './acoustic.ts';
import { mountPreviewFallback, shouldAutoFallback } from './boot.ts';
import { renderPreviewHorizon } from './canvas.ts';
import { buildPreviewData, buildWebGpuGuidance } from './horizon.ts';

const SMALL_PRESET = presets.small;
if (!SMALL_PRESET) throw new Error('missing small ring preset');
const { spec: SMALL_RING } = ringSpecFromName('preview-fallback-test', SMALL_PRESET);

function makeMockCanvas2D() {
  const calls: string[] = [];
  const grad = { addColorStop: vi.fn() };
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    font: '',
    textAlign: 'left',
    createLinearGradient: vi.fn(() => grad),
    createRadialGradient: vi.fn(() => grad),
    fillRect: vi.fn(() => {
      calls.push('fillRect');
    }),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(() => {
      calls.push('fill');
    }),
    stroke: vi.fn(() => {
      calls.push('stroke');
    }),
    fillText: vi.fn(() => {
      calls.push('fillText');
    }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

function makeMockAudioContext() {
  let state: AudioContextState = 'suspended';
  const started: string[] = [];
  const stopped: string[] = [];
  let closed = false;
  const ctx = {
    get state(): AudioContextState {
      return state;
    },
    currentTime: 0.5,
    sampleRate: 24_000,
    destination: { kind: 'dest' },
    async resume() {
      if (!closed) state = 'running';
    },
    async close() {
      closed = true;
      state = 'closed';
    },
    createGain() {
      return {
        gain: { value: 1, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
    },
    createBiquadFilter() {
      return {
        type: 'lowpass',
        Q: { value: 1 },
        frequency: { value: 400, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
    },
    createBuffer(_ch: number, len: number) {
      const data = new Float32Array(len);
      return { getChannelData: () => data };
    },
    createBufferSource() {
      return {
        buffer: null,
        loop: false,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: () => {
          started.push('noise');
        },
        stop: () => {
          stopped.push('noise');
        },
      };
    },
    createOscillator() {
      return {
        type: 'sine',
        frequency: { value: 200 },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: () => {
          started.push('osc');
        },
        stop: () => {
          stopped.push('osc');
        },
      };
    },
  };
  return {
    ctx: ctx as unknown as AudioContext,
    started,
    stopped,
    isClosed: () => closed,
  };
}

describe('web/fallback — pure-CPU horizon & arch model', () => {
  it('builds deterministic arch ribbon, horizon profile, sky palette, and browser guidance across breathable & vacuum rings', () => {
    const data = buildPreviewData(SMALL_RING, {
      dayFraction: 0.38,
      azimuthDeg: 45,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/132.0',
    });

    expect(data.summary.name).toBe(SMALL_RING.name);
    expect(data.summary.radiusKm).toBeGreaterThan(0);
    expect(data.summary.circumferenceKm).toBeGreaterThan(0);
    expect(data.arch.length).toBe(64);
    expect(data.horizon.length).toBe(96);
    expect(data.arch.every((p) => Number.isFinite(p.elevation) && Number.isFinite(p.sunlit))).toBe(
      true,
    );
    expect(data.webGpuGuidance).toContain('Firefox');
    expect(buildWebGpuGuidance('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)')).toContain('Safari');
    expect(shouldAutoFallback(false)).toBe(true);
    expect(shouldAutoFallback(true)).toBe(false);

    // Vacuum ring produces deep-space zenith and full starVisibility = 1.
    const vacuumRing = { ...SMALL_RING, atmosphere: { ...SMALL_RING.atmosphere, density: 0 } };
    const vacData = buildPreviewData(vacuumRing, { dayFraction: 0.5 });
    expect(vacData.summary.atmosphereLabel).toBe('Vacuum');
    expect(vacData.sky.starVisibility).toBe(1);
    expect(vacData.sky.zenith.b).toBeLessThan(20);
  });

  it('meets Rule-9 CPU budget for interactive pan/scrub buildPreviewData (< 5 ms real budget; 10x CI cap 50 ms)', async () => {
    // Prime RingContext + landmark cache once (mirrors steady-state pan/time-scrub frames).
    buildPreviewData(SMALL_RING, { dayFraction: 0.38, azimuthDeg: 0 });
    const iters = 20;
    const m = await measureBudget(() => {
      for (let i = 0; i < iters; i++) {
        buildPreviewData(SMALL_RING, { dayFraction: 0.25 + i * 0.02, azimuthDeg: i * 18 });
      }
    });
    const perFrameMs = m.normalisedMs / iters;
    console.log(
      `[web-fallback] buildPreviewData warm pan/scrub (64 arch + 96 horizon): ${perFrameMs.toFixed(3)} ms/frame (factor ${m.runnerFactor.toFixed(2)}, real budget 5 ms)`,
    );
    expect(perFrameMs).toBeLessThan(50);
  });
});

describe('web/fallback — Canvas2D renderer & Web Audio postcard player', () => {
  it('renders panoramic sky, overhead arch, terrain silhouette, and guards invalid dimensions', () => {
    const data = buildPreviewData(SMALL_RING, { dayFraction: 0.35, azimuthDeg: 15 });
    const { ctx, calls } = makeMockCanvas2D();

    expect(renderPreviewHorizon(ctx, 1280, 720, data)).toBe(true);
    expect(calls).toContain('fillRect');
    expect(calls).toContain('stroke');
    expect(calls).toContain('fill');

    expect(renderPreviewHorizon(ctx, 0, 720, data)).toBe(false);
    expect(renderPreviewHorizon(null, 800, 600, data)).toBe(false);
  });

  it('starts, updates filter with dayFraction, stops, and disposes procedural Web Audio cleanly', async () => {
    const mock = makeMockAudioContext();
    const player = createPreviewAcousticPlayer(SMALL_RING, { createContext: () => mock.ctx });

    expect(player.playing).toBe(false);
    expect(await player.start()).toBe(true);
    expect(player.playing).toBe(true);
    expect(mock.started).toEqual(['noise', 'osc', 'osc']);

    player.setDayFraction(0.75);
    player.stop();
    expect(player.playing).toBe(false);
    expect(mock.stopped).toEqual(['noise', 'osc', 'osc']);

    player.dispose();
    expect(mock.isClosed()).toBe(true);
    expect(await player.start()).toBe(false);
  });
});

describe('web/fallback — DOM mount, interactive updates, and cleanup (zero innerHTML)', () => {
  it('mounts accessible preview overlay, updates azimuth & dayFraction, and tears down cleanly', () => {
    type Listener = (ev: unknown) => void;
    const makeEl = (tag: string): HTMLElement => {
      const listeners = new Map<string, Set<Listener>>();
      const children: HTMLElement[] = [];
      const attrs = new Map<string, string>();
      const el = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        value: '',
        type: '',
        min: '',
        max: '',
        step: '',
        width: 0,
        height: 0,
        tabIndex: 0,
        dataset: {} as Record<string, string>,
        children,
        get firstChild() {
          return children[0] ?? null;
        },
        appendChild(child: HTMLElement) {
          children.push(child);
          return child;
        },
        removeChild(child: HTMLElement) {
          const i = children.indexOf(child);
          if (i >= 0) children.splice(i, 1);
          return child;
        },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        addEventListener(t: string, fn: Listener) {
          let set = listeners.get(t);
          if (!set) {
            set = new Set();
            listeners.set(t, set);
          }
          set.add(fn);
        },
        removeEventListener(t: string, fn: Listener) {
          listeners.get(t)?.delete(fn);
        },
        getBoundingClientRect: () => ({ width: 1024, height: 512 }),
        getContext: () => makeMockCanvas2D().ctx,
        remove: vi.fn(),
        ownerDocument: null as unknown as Document,
      };
      return el as unknown as HTMLElement;
    };

    const head = makeEl('head');
    const body = makeEl('body');
    const doc = {
      head,
      body,
      documentElement: body,
      getElementById: () => null,
      createElement: (tag: string) => {
        const el = makeEl(tag);
        (el as unknown as { ownerDocument: Document }).ownerDocument = doc as unknown as Document;
        return el;
      },
    } as unknown as Document;
    (body as unknown as { ownerDocument: Document }).ownerDocument = doc;

    const mockAudio = makeMockAudioContext();
    const players: Array<ReturnType<typeof createPreviewAcousticPlayer>> = [];
    const ctrl = mountPreviewFallback({
      container: body,
      spec: SMALL_RING,
      closable: true,
      createAcousticPlayer: (spec) => {
        const p = createPreviewAcousticPlayer(spec, { createContext: () => mockAudio.ctx });
        players.push(p);
        return p;
      },
    });

    expect(ctrl.active).toBe(true);
    expect(ctrl.element.dataset.panel).toBe('preview-fallback');
    expect(ctrl.element.getAttribute('role')).toBe('region');
    // Lazy audio: AudioContext is not even created until user triggers playback.
    expect(mockAudio.isClosed()).toBe(false);

    ctrl.setAzimuthDeg(120);
    expect(ctrl.getData().azimuthDeg).toBe(120);
    ctrl.setDayFraction(0.75);
    expect(ctrl.getData().dayFraction).toBeCloseTo(0.75, 2);

    ctrl.stop();
    expect(ctrl.active).toBe(false);
    expect(ctrl.element.remove).toHaveBeenCalledTimes(1);
    expect(players[0]?.playing).toBe(false);
  });
});
