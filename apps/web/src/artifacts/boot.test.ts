import type { ChimeAudioHandle, ChimeParams } from '@arcward/audio';
import { emptyViewState, type RingPos, type RingSpec } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { type ArtifactSnapshot, RingArtifactLog } from '@arcward/sim';
import {
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  PHYSICAL_ARTIFACTS_ACTION_EVENT,
  PHYSICAL_ARTIFACTS_EVENT,
  type PhysicalArtifactsPanelDetail,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { AUDIO_A11Y_CHANGE_EVENT, AUDIO_A11Y_STORAGE_KEY } from '../audio/a11y-bridge.ts';
import { attachPhysicalArtifacts, shouldIgnoreArtifactHotkey } from './boot.ts';
import type { ArtifactStore } from './store.ts';

function makeEventDoc(): Document {
  const et = new EventTarget();
  return Object.assign(et, {
    querySelector: () => null,
    activeElement: null,
    documentElement: { classList: { contains: () => false } },
  }) as unknown as Document;
}

function makeEventWin(): Window {
  const et = new EventTarget();
  return Object.assign(et, {
    location: { origin: 'https://arcward.app', search: '' },
  }) as unknown as Window;
}

function makeMemoryStore(
  initial: ArtifactSnapshot | null = null,
  deferred?: { promise: Promise<ArtifactSnapshot | null> },
): ArtifactStore {
  return {
    load: vi.fn(async () => (deferred ? deferred.promise : initial)),
    save: vi.fn(),
    flush: vi.fn(async () => {}),
    backend: () => 'memory',
    dispose: vi.fn(),
  };
}

function makeFakeChimeAudio() {
  const volumes: number[] = [];
  const params: Array<Readonly<Partial<ChimeParams>>> = [];
  const stop = vi.fn();
  const handle: ChimeAudioHandle = {
    ready: Promise.resolve(),
    output: {} as GainNode,
    underruns: null,
    setVolume(v: number) {
      volumes.push(v);
    },
    setParams(patch: Readonly<Partial<ChimeParams>>) {
      params.push(patch);
    },
    stats: async () => ({
      blocks: 0,
      paramReads: 0,
      failedParamReads: 0,
      chimeLevel: 0,
      sharedParams: false,
      underruns: null,
    }),
    stop,
  };
  return { handle, volumes, params, stop };
}

class FakeAudioContext {
  state: AudioContextState = 'running';
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {});
}

describe('apps/web/artifacts/boot (#1933)', () => {
  const origAudioContext = globalThis.AudioContext;

  afterEach(() => {
    if (origAudioContext === undefined) {
      delete (globalThis as { AudioContext?: unknown }).AudioContext;
    } else {
      globalThis.AudioContext = origAudioContext;
    }
  });

  it('wires ?flags=a11y-settings ambienceGain & monoAudio into ChimeAudioHandle and unsubscribes on stop()', async () => {
    globalThis.AudioContext = FakeAudioContext as unknown as typeof AudioContext;
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const doc = makeEventDoc();
    const win = makeEventWin();
    const chimeMock = makeFakeChimeAudio();
    const cueEvents: Array<Record<string, unknown>> = [];
    doc.addEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, (ev) => {
      cueEvents.push((ev as CustomEvent<Record<string, unknown>>).detail);
    });

    const viewPos: RingPos = { ts0: 10, s: 12, u: 0, h: 2 };
    const fakeApp = {
      spec,
      readLiveView: () => ({ tick: 1, pos: { ...viewPos }, look: [0, 0] as [number, number] }),
      sim: { on: () => () => {}, send() {} },
    } as unknown as App;

    const storedPrefs = new Map<string, string>([
      [
        AUDIO_A11Y_STORAGE_KEY,
        JSON.stringify({ monoAudio: true, ambienceGain: 0.5, effectsGain: 1, uiGain: 1 }),
      ],
    ]);

    const ctrl = attachPhysicalArtifacts(fakeApp, {
      doc,
      win,
      store: makeMemoryStore(),
      initialSpawnAnchor: { ts0: 2, s: 0, u: 0, h: 2 },
      featureSourceFactory: () => ({ featuresNear: () => [] }),
      startChimeAudioFn: () => chimeMock.handle,
      storage: { getItem: (k: string) => storedPrefs.get(k) ?? null },
    });

    // Place a chime right at the player so it is immediately audible.
    doc.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
        detail: { type: 'place-chime', scale: 'lydian', material: 'glass' },
      }),
    );

    // User gesture starts AudioContext + chime synth -> hydrated a11y prefs must apply immediately.
    win.dispatchEvent(new Event('pointerdown'));
    expect(chimeMock.volumes[0]).toBeCloseTo(0.7 * 0.5, 6);
    expect(chimeMock.params.some((p) => p.mono === true && (p.gain ?? 0) > 0)).toBe(true);
    expect(cueEvents).toHaveLength(1);
    expect(cueEvents[0]?.kind).toBe('chime');

    // Live a11y update toggles monoAudio off and raises ambienceGain to 0.8.
    const prevVolCount = chimeMock.volumes.length;
    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: false, ambienceGain: 0.8 },
      }),
    );
    expect(chimeMock.volumes.length).toBe(prevVolCount + 1);
    expect(chimeMock.volumes.at(-1)).toBeCloseTo(0.7 * 0.8, 6);
    expect(chimeMock.params.at(-1)?.mono).toBe(false);

    // Stop unsubscribes from live a11y updates, flushes injected store, and isolates chimeAudio.stop() throws.
    chimeMock.stop.mockImplementationOnce(() => {
      throw new Error('audio teardown boom');
    });
    expect(() => ctrl.stop()).not.toThrow();
    expect(chimeMock.stop).toHaveBeenCalledTimes(1);
    const volCountAfterStop = chimeMock.volumes.length;
    doc.dispatchEvent(
      new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
        detail: { monoAudio: true, ambienceGain: 0.2 },
      }),
    );
    expect(chimeMock.volumes.length).toBe(volCountAfterStop);
  });

  it('checks doc.activeElement in shouldIgnoreArtifactHotkey and separates invalid-scale vs invalid-material errors', () => {
    const docWithFocusedInput = {
      querySelector: () => null,
      activeElement: { tagName: 'INPUT', type: 'text' },
    } as unknown as Document;

    expect(
      shouldIgnoreArtifactHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: { tagName: 'BODY' } as unknown as EventTarget,
        },
        docWithFocusedInput,
      ),
    ).toBe(true);

    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const doc = makeEventDoc();
    const win = makeEventWin();
    const state: { lastDetail: PhysicalArtifactsPanelDetail | null } = { lastDetail: null };
    doc.addEventListener(PHYSICAL_ARTIFACTS_EVENT, (ev) => {
      state.lastDetail = (ev as CustomEvent<PhysicalArtifactsPanelDetail>).detail;
    });

    const fakeApp = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 10, s: 12, u: 0, h: 2 },
        look: [0, 0] as [number, number],
      }),
      sim: { on: () => () => {}, send() {} },
    } as unknown as App;

    const ctrl = attachPhysicalArtifacts(fakeApp, {
      doc,
      win,
      store: makeMemoryStore(),
      featureSourceFactory: () => {
        throw new Error('boom');
      },
    });

    doc.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
        detail: { type: 'place-chime', scale: 'bogus', material: 'glass' },
      }),
    );
    expect(state.lastDetail?.status?.text).toBe('Choose a valid chime scale.');

    doc.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
        detail: { type: 'place-chime', scale: 'lydian', material: 'bogus' },
      }),
    );
    expect(state.lastDetail?.status?.text).toBe('Choose a valid chime material.');

    ctrl.stop();
  });

  it('guards non-finite live/view poses, malformed onRingChange, and preserves distinct pre-load placements at simTimeS=0', async () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const rk = ringKey(spec);
    const doc = makeEventDoc();
    const win = makeEventWin();

    const state: {
      lastDetail: PhysicalArtifactsPanelDetail | null;
      onViewCb: ((m: { pos: RingPos; look: [number, number]; timeS: number }) => void) | null;
      onRingCb: ((next: { spec?: RingSpec; spawn?: RingPos }) => void) | null;
    } = { lastDetail: null, onViewCb: null, onRingCb: null };
    doc.addEventListener(PHYSICAL_ARTIFACTS_EVENT, (ev) => {
      state.lastDetail = (ev as CustomEvent<PhysicalArtifactsPanelDetail>).detail;
    });

    let livePos: RingPos = { ts0: 10, s: 12, u: 0, h: 2 };
    let liveLook: [number, number] = [0.25, 0.1];

    const fakeApp = {
      spec,
      readLiveView: () => ({ tick: 1, pos: livePos, look: liveLook }),
      readCurrentView: () => ({ pos: { ts0: 10, s: 12, u: 0, h: 2 }, look: [0, 0] }),
      onRingChange(fn: (next: { spec?: RingSpec; spawn?: RingPos }) => void) {
        state.onRingCb = fn;
        return () => {
          state.onRingCb = null;
        };
      },
      sim: {
        on(type: string, fn: (m: { pos: RingPos; look: [number, number]; timeS: number }) => void) {
          if (type === 'view') state.onViewCb = fn;
          return () => {
            state.onViewCb = null;
          };
        },
        send() {},
      },
    } as unknown as App;

    // Persisted snapshot has a chime at simTimeS=0 (seq=1) at a DIFFERENT position & material.
    const persistedLog = new RingArtifactLog(rk);
    persistedLog.applyPlaceChime(
      { ts0: 12, s: 25, u: 10, h: 3 },
      'pentatonic',
      'brass',
      0,
      spec.circumferenceM,
      'local',
    );
    const persistedSnap = persistedLog.exportSnapshot();

    let resolveLoad!: (snap: ArtifactSnapshot | null) => void;
    const loadPromise = new Promise<ArtifactSnapshot | null>((resolve) => {
      resolveLoad = resolve;
    });

    const ctrl = attachPhysicalArtifacts(fakeApp, {
      doc,
      win,
      store: makeMemoryStore(null, { promise: loadPromise }),
      initialSpawnAnchor: { ts0: 2, s: 0, u: 0, h: 2 },
      featureSourceFactory: () => ({ featuresNear: () => [] }),
    });

    // Place a brand new chime at simTimeS=0 (also seq=1) before store.load resolves.
    doc.dispatchEvent(
      new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
        detail: { type: 'place-chime', scale: 'lydian', material: 'glass' },
      }),
    );
    expect(state.lastDetail?.counts?.chime).toBe(1);

    // Resolve persisted snapshot -> both chimes must survive!
    resolveLoad(persistedSnap);
    await vi.waitFor(() => expect(state.lastDetail?.counts?.chime).toBe(2), {
      interval: 1,
      timeout: 5_000,
    });

    // Non-finite view event must be ignored and never poison readView.
    state.onViewCb?.({
      pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
      look: [Number.NaN, 0],
      timeS: 5,
    });
    livePos = { ts0: Number.POSITIVE_INFINITY, s: 0, u: 0, h: 0 };
    liveLook = [Number.NaN, Number.NaN];
    const out = emptyViewState();
    expect(state.lastDetail?.readView?.(out)).toBe(true);
    expect(Number.isFinite(out.ts0)).toBe(true);
    expect(Number.isFinite(out.yaw)).toBe(true);

    // Malformed onRingChange without spec must not throw.
    expect(() => state.onRingCb?.({})).not.toThrow();

    ctrl.stop();
  });

  it('guards body.aw-clean hotkey, prototype/array actions, silences chimes on airless vacuum rings, and copies /w/ permalinks', async () => {
    const cleanBodyDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(
      shouldIgnoreArtifactHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        },
        cleanBodyDoc,
      ),
    ).toBe(true);

    const base = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const vacuumSpec: RingSpec = {
      ...base,
      atmosphere: { ...base.atmosphere, density: 0 },
    };
    const doc = makeEventDoc();
    const win = makeEventWin();
    let lastDetail: PhysicalArtifactsPanelDetail | null = null;
    const cues: unknown[] = [];
    doc.addEventListener(PHYSICAL_ARTIFACTS_EVENT, (ev) => {
      lastDetail = (ev as CustomEvent<PhysicalArtifactsPanelDetail>).detail;
    });
    doc.addEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, (ev) => {
      cues.push((ev as CustomEvent).detail);
    });

    const copied: string[] = [];
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text: string) => {
            copied.push(text);
          },
        },
      },
    });

    const fakeApp = {
      spec: vacuumSpec,
      address: {
        ring: vacuumSpec.name,
        overrides: { ringClass: 'ringlet' },
        flags: ['physical-artifacts'],
        shared: true,
      },
      readLiveView: () => ({
        tick: 1200,
        pos: { ts0: 10, s: 12, u: 0, h: 2 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
      sim: { on: () => () => {}, send: () => {} },
    } as unknown as App;

    const ctrl = attachPhysicalArtifacts(fakeApp, {
      doc,
      win,
      origin: 'https://arcward.app',
      store: makeMemoryStore(null),
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 2 },
      featureSourceFactory: () => ({ featuresNear: () => [] }),
    });

    try {
      // Prototype-spoofed and array actions are ignored
      doc.dispatchEvent(
        new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
          detail: Object.create({ type: 'place-chime', scale: 'lydian', material: 'glass' }),
        }),
      );
      doc.dispatchEvent(
        new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
          detail: Object.assign([], { type: 'place-chime', scale: 'lydian', material: 'glass' }),
        }),
      );
      expect((lastDetail as PhysicalArtifactsPanelDetail | null)?.counts?.chime).toBe(0);

      // Valid chime placed on airless vacuum ring -> 0 audible chimes & 0 soundscape cues
      doc.dispatchEvent(
        new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
          detail: { type: 'place-chime', scale: 'lydian', material: 'glass' },
        }),
      );
      const detailAfterPlace = lastDetail as PhysicalArtifactsPanelDetail | null;
      expect(detailAfterPlace?.counts?.chime).toBe(1);
      expect(detailAfterPlace?.audibleChimeId).toBeNull();
      expect(cues).toHaveLength(0);

      // copy-permalink on shared /w/ world preserves /w/ and ringClass override
      const id = detailAfterPlace?.artifacts?.[0]?.id;
      expect(typeof id).toBe('string');
      doc.dispatchEvent(
        new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, {
          detail: { type: 'copy-permalink', id },
        }),
      );
      await vi.waitFor(() => expect(copied).toHaveLength(1));
      expect(copied[0]).toMatch(/^https:\/\/arcward\.app\/w\/amber-reach\//);
      expect(copied[0]).toContain('class=ringlet');
    } finally {
      ctrl.stop();
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
    }
  });
});
