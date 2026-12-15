import {
  type AmbientMusicController,
  AUDIO_BUS_CATEGORIES,
  AUDIO_DIRECTOR_FLAG as CORE_AUDIO_DIRECTOR_FLAG,
  computeBiomeAmbienceTargets,
  createAudioDirector,
  DEFAULT_CATEGORY_GAINS,
  emptyBiomeAmbienceSample,
  resetSharedAudioDirector,
} from '@arcward/audio';
import type { LightSample } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_A11Y_CHANGE_EVENT,
  AUDIO_CAPTIONS_CUE_EVENT,
  AUDIO_SOUNDSCAPE_STATE_EVENT,
} from '../audio/a11y-bridge.ts';
import { createAudioGestureUnlock, releaseUnlockedAudioContext } from '../audio/gesture-unlock.ts';
import flag, { AUDIO_DIRECTOR_ACTIVE_ATTR, AUDIO_DIRECTOR_FLAG } from '../flags/audio-director.ts';
import {
  AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK,
  attachAudioDirector,
  type LightModuleLike,
} from './boot.ts';
import { createFakeApp, FakeEventTarget, makeSpec } from './test-fixtures.ts';
import {
  AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
  AUDIO_DIRECTOR_BEACON_BASE_GAIN,
  AUDIO_DIRECTOR_BIOME_BASE_GAIN,
  AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
  AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN,
  AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
  AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
  AUDIO_DIRECTOR_DESERT_BASE_GAIN,
  AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN,
  AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
  AUDIO_DIRECTOR_GLOBAL_KEY,
  AUDIO_DIRECTOR_HABITAT_BASE_GAIN,
  AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
  AUDIO_DIRECTOR_MUSIC_BASE_GAIN,
  AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
  AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
  AUDIO_DIRECTOR_SHELTER_BASE_GAIN,
  AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
  AUDIO_DIRECTOR_STATUS_EVENT,
  AUDIO_DIRECTOR_STORM_BASE_GAIN,
  AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
  AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN,
  AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
  AUDIO_DIRECTOR_WATER_BASE_GAIN,
  type AudioCaptionDetail,
  type AudioDirectorStatus,
  acousticCueToCaptionDetail,
  buildCoralLagoonSample,
  buildRedwoodCanopySample,
  buildTidalEstuarySample,
  createEclipseTracker,
  detectEclipseTransition,
  ringSpecToMusicSeed,
  shouldToggleAudioDirectorMute,
  windSpeedToIntensity,
} from './types.ts';

describe('apps/web/src/audio-director', () => {
  it('connects ring-seeded music to RingSpec, updates on onRingChange, and syncs a11y + weather + caves', () => {
    const now = 10_000;
    const winTarget = new FakeEventTarget() as unknown as Window & Record<string, unknown>;
    const docTarget = new FakeEventTarget();
    const fake = createFakeApp(
      makeSpec({ seed: 11n, starClass: 'red', ringClass: 'bishop', radiusM: 1e6 }),
    );
    const director = createAudioDirector({ context: null, nowMs: () => now });

    const ctrl = attachAudioDirector(fake.app, {
      director,
      win: winTarget,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => now,
      pollMs: 0,
      lightMod: null,
    });

    // Initial red-star bishop profile -> dorian mode
    expect(ctrl.music.profile.starClass).toBe('red');
    expect(ctrl.music.profile.modeName).toBe('dorian');
    expect(winTarget[AUDIO_DIRECTOR_GLOBAL_KEY]).toBe(ctrl);
    // Boot a11y sync (default 1.0 sliders) preserves DEFAULT_CATEGORY_GAINS instead of overwriting to 1.0 (#6552)
    const initialMix = director.getMixState();
    for (const cat of AUDIO_BUS_CATEGORIES) {
      expect(initialMix.categories[cat]).toBeCloseTo(DEFAULT_CATEGORY_GAINS[cat], 4);
    }

    // Hot-swap to white-star great ring -> open-fifth mode & longer dissolve tail
    const prevTail = ctrl.music.profile.dissolveTailS;
    fake.swapRing(makeSpec({ seed: 99n, starClass: 'white', ringClass: 'great', radiusM: 1.5e11 }));
    expect(ctrl.music.profile.starClass).toBe('white');
    expect(ctrl.music.profile.modeName).toBe('open-fifth');
    expect(ctrl.music.profile.dissolveTailS).toBeGreaterThan(prevTail);

    // Weather event modulates windIntensity & StormSeverity ('warning' | 'watch' | 'calm') ducking
    docTarget.emit('arcward:weather', { windSpeedMps: 18, severity: 'warning' });
    expect(ctrl.music.params.windIntensity).toBeCloseTo(0.75, 2);
    expect(ctrl.music.params.duck).toBeCloseTo(0.35, 2);

    docTarget.emit('arcward:weather', { windSpeedMps: 12, severity: 'watch' });
    expect(ctrl.music.params.windIntensity).toBeCloseTo(0.5, 2);
    expect(ctrl.music.params.duck).toBeCloseTo(0.2, 2);

    docTarget.emit('arcward:weather', { windSpeedMps: 6, severity: 'calm' });
    expect(ctrl.music.params.windIntensity).toBeCloseTo(0.25, 2);
    expect(ctrl.music.params.duck).toBe(0);

    // Underground caves event modulates enclosure
    docTarget.emit('arcward:underground-cave-acoustics', { enclosure: 0.82 });
    expect(ctrl.music.params.enclosure).toBeCloseTo(0.82, 2);

    // a11y-settings updates scale mono & per-category gains against DEFAULT_CATEGORY_GAINS (#6552)
    docTarget.emit(AUDIO_A11Y_CHANGE_EVENT, {
      monoAudio: true,
      ambienceGain: 0.5,
      effectsGain: 0.4,
      uiGain: 0.25,
    });
    const mix = director.getMixState();
    expect(mix.mono).toBe(true);
    expect(mix.categories.ambience).toBeCloseTo(DEFAULT_CATEGORY_GAINS.ambience * 0.5, 4);
    expect(mix.categories.soundscape).toBeCloseTo(DEFAULT_CATEGORY_GAINS.soundscape * 0.5, 4);
    expect(mix.categories.weather).toBeCloseTo(DEFAULT_CATEGORY_GAINS.weather * 0.5, 4);
    expect(mix.categories.stings).toBeCloseTo(DEFAULT_CATEGORY_GAINS.stings * 0.4, 4);
    expect(mix.categories.fauna).toBeCloseTo(DEFAULT_CATEGORY_GAINS.fauna * 0.4, 4);
    expect(mix.categories.craft).toBeCloseTo(DEFAULT_CATEGORY_GAINS.craft * 0.4, 4);
    expect(mix.categories.footsteps).toBeCloseTo(DEFAULT_CATEGORY_GAINS.footsteps * 0.4, 4);
    expect(mix.categories.echoStones).toBeCloseTo(DEFAULT_CATEGORY_GAINS.echoStones * 0.4, 4);
    expect(mix.categories.ui).toBeCloseTo(DEFAULT_CATEGORY_GAINS.ui * 0.25, 4);
    expect(ctrl.music.params.mono).toBe(true);
    expect(ctrl.music.params.gain).toBeCloseTo(AUDIO_DIRECTOR_MUSIC_BASE_GAIN * 0.5, 3);

    ctrl.stop();
    expect(winTarget[AUDIO_DIRECTOR_GLOBAL_KEY]).toBeUndefined();
    expect(ctrl.getStatus().active).toBe(false);
    director.dispose();
  });

  it('triggers earned blooms for discovery, survey, eclipse, dawn, and arch-rise and bridges cues to WCAG captions', () => {
    let now = 5_000;
    let sunVisible = 1;
    let skyLight = 1;
    const lightMod: LightModuleLike = {
      createLightSample: () => ({ sunVisible: 1, skyLight: 1 }) as unknown as LightSample,
      lightAtInto: (_spec, _s, _u, _t, out) => {
        (out as { sunVisible: number; skyLight: number }).sunVisible = sunVisible;
        (out as { sunVisible: number; skyLight: number }).skyLight = skyLight;
      },
    };

    const winTarget = new FakeEventTarget() as unknown as Window & Record<string, unknown>;
    const docTarget = new FakeEventTarget();
    const fake = createFakeApp();
    const director = createAudioDirector({ context: null, nowMs: () => now });

    const ctrl = attachAudioDirector(fake.app, {
      director,
      win: winTarget,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => now,
      pollMs: 0,
      lightMod,
      worldgenMod: null,
    });

    const captions = (): AudioCaptionDetail[] =>
      docTarget.dispatched
        .filter((e) => e.type === AUDIO_CAPTIONS_CUE_EVENT)
        .map((e) => e.detail as AudioCaptionDetail);

    // 1. Discovery -> 'overlook' bloom + WCAG caption
    fake.emitSim('discovery', { entry: { id: 'ridge-1' } });
    expect(ctrl.getStatus().lastBloom).toBe('overlook');
    expect(captions().some((c) => c.label === 'Overlook discovery motif')).toBe(true);

    // 2. Survey after cooldown -> 'horizon' bloom
    now += 10_000;
    fake.emitSim('survey', { distanceM: 500 });
    expect(ctrl.getStatus().lastBloom).toBe('horizon');
    expect(captions().some((c) => c.label === 'Distant horizon motif')).toBe(true);

    // 3. Sunlit -> shadow-square eclipse drop -> 'eclipse' bloom
    now += 10_000;
    sunVisible = 0.08;
    skyLight = 0.35;
    ctrl.sampleNow();
    expect(ctrl.getStatus().lastBloom).toBe('eclipse');
    expect(ctrl.music.params.eclipse).toBeCloseTo(0.92, 2);
    expect(captions().some((c) => c.label === 'Eclipse hushed resonance')).toBe(true);

    // 4. Sustained deep night (>= 12 s) -> sunlit dawn -> 'dawn' bloom
    sunVisible = 0;
    skyLight = 0.02;
    for (let i = 0; i < 4; i++) {
      now += 4_000;
      ctrl.sampleNow();
    }
    now += 4_000;
    sunVisible = 0.95;
    skyLight = 0.9;
    ctrl.sampleNow();
    expect(ctrl.getStatus().lastBloom).toBe('dawn');
    expect(captions().some((c) => c.label === 'Dawn ambient harmony rising')).toBe(true);

    // 5. High-ground upward arch gaze -> 'arch-rise' bloom
    now += 10_000;
    fake.setLivePose({ ts0: 0, s: 100, u: 0, h: 180 }, [0, 0.32]);
    ctrl.sampleNow();
    expect(ctrl.getStatus().lastBloom).toBe('arch-rise');
    expect(captions().some((c) => c.label === 'Arch horizon chord swelling')).toBe(true);

    // 6. Arbitrary AcousticCue emitted on director.cues projects bearing relative to listener yaw
    fake.setLivePose({ ts0: 0, s: 100, u: 0, h: 180 }, [0, 0]); // facing +s; right = +u (bearing 90°)
    director.emitCue({
      kind: 'waterfall',
      caption: 'Roaring cascade ahead-right',
      intensity: 0.8,
      bearingDeg: 90,
    });
    const lastCap = captions().at(-1);
    expect(lastCap?.kind).toBe('director-waterfall');
    expect(lastCap?.direction).toBe('right');
    expect(lastCap?.pan).toBe(1);

    ctrl.stop();
    director.dispose();
  });

  it('handles gesture unlock, Alt+Shift+D mute guards, status events, and idempotent stop()', () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const fake = createFakeApp();
    const director = createAudioDirector({ context: null });

    const ctrl = attachAudioDirector(fake.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
    });

    expect(ctrl.unlocked).toBe(false);
    expect(ctrl.muted).toBe(false);

    // First pointerdown unlocks audio
    winTarget.emit('pointerdown');
    expect(ctrl.unlocked).toBe(true);

    // Plain KeyD, Ctrl+Alt+Shift+D, IME, repeat, inputs, modals, and Clean View are ignored
    expect(shouldToggleAudioDirectorMute({ code: 'KeyD' })).toBe(false);
    expect(
      shouldToggleAudioDirectorMute({ code: 'KeyD', altKey: true, shiftKey: true, ctrlKey: true }),
    ).toBe(false);
    expect(
      shouldToggleAudioDirectorMute({
        code: 'KeyD',
        altKey: true,
        shiftKey: true,
        isComposing: true,
      }),
    ).toBe(false);
    expect(
      shouldToggleAudioDirectorMute({ code: 'KeyD', altKey: true, shiftKey: true, repeat: true }),
    ).toBe(false);
    expect(
      shouldToggleAudioDirectorMute({
        code: 'KeyD',
        altKey: true,
        shiftKey: true,
        composedPath: () => [{ tagName: 'INPUT' }],
      }),
    ).toBe(false);

    docTarget.queryMatch['.aw-ui.aw-clean'] = {};
    expect(
      shouldToggleAudioDirectorMute(
        { code: 'KeyD', altKey: true, shiftKey: true },
        docTarget as unknown as Document,
      ),
    ).toBe(false);
    delete docTarget.queryMatch['.aw-ui.aw-clean'];

    // Valid Alt+Shift+D mutes both director & music and emits status event + caption
    let prevented = false;
    winTarget.dispatchEvent({
      type: 'keydown',
      code: 'KeyD',
      altKey: true,
      shiftKey: true,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as Event);
    expect(prevented).toBe(true);
    expect(ctrl.muted).toBe(true);
    expect(director.getMixState().muted).toBe(true);
    expect(ctrl.music.params.gain).toBe(0);

    const statusEvents = docTarget.dispatched
      .filter((e) => e.type === AUDIO_DIRECTOR_STATUS_EVENT)
      .map((e) => e.detail as AudioDirectorStatus);
    expect(statusEvents.at(-1)?.muted).toBe(true);

    // Toggle back unmuted
    expect(ctrl.toggleMute()).toBe(false);
    expect(ctrl.muted).toBe(false);
    expect(ctrl.music.params.gain).toBeCloseTo(AUDIO_DIRECTOR_MUSIC_BASE_GAIN, 3);

    // Idempotent stop removes all listeners and ignores post-stop cues/keys
    ctrl.stop();
    ctrl.stop();
    const countAfterStop = docTarget.dispatched.length;
    director.emitCue({ kind: 'wind', caption: 'Post-stop wind', intensity: 0.5 });
    expect(docTarget.dispatched.length).toBe(countAfterStop);
    expect(winTarget.listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(docTarget.listeners.get('arcward:weather')?.size ?? 0).toBe(0);
    director.dispose();
  });

  it('validates pure helper edge cases and flag cold-boot bundle hygiene', () => {
    expect(windSpeedToIntensity(-5)).toBe(0);
    expect(windSpeedToIntensity(Number.NaN)).toBe(0);
    expect(windSpeedToIntensity(48)).toBe(1);

    const tracker = createEclipseTracker();
    expect(detectEclipseTransition(tracker, 0.1, 0.3, 1_000)).toBe(false); // never sunlit yet
    expect(detectEclipseTransition(tracker, 0.8, 0.9, 2_000)).toBe(false); // sunlit
    expect(detectEclipseTransition(tracker, 0.1, 0.3, 3_000)).toBe(true); // eclipse onset!
    expect(detectEclipseTransition(tracker, 0.1, 0.3, 4_000)).toBe(false); // already in eclipse

    const leftCue = acousticCueToCaptionDetail(
      {
        id: 'c1',
        seq: 1,
        kind: 'thunder',
        caption: 'Distant thunder',
        intensity: 0.9,
        bearingDeg: 270, // -u => left when facing +s (yaw = 0)
        distM: 1200,
        pos: null,
        timestampMs: 500,
        expiresAtMs: 4000,
      },
      0,
    );
    expect(leftCue.direction).toBe('left');
    expect(leftCue.pan).toBe(-1);

    // Flag name parity & ringSpecToMusicSeed condition patina mapping
    expect(AUDIO_DIRECTOR_FLAG).toBe(CORE_AUDIO_DIRECTOR_FLAG);
    expect(flag.name).toBe('audio-director');
    const wreckedSeed = ringSpecToMusicSeed(
      makeSpec({ starClass: 'orange', condition: 'wrecked', radiusM: 6.4e6 }),
    );
    expect(wreckedSeed?.starClass).toBe('orange');
    expect(wreckedSeed?.age).toBe(0.95);
    expect(ringSpecToMusicSeed(null)).toBeNull();
  });

  it('keeps touchend/click/keydown retry listeners active when AudioDirector context stays suspended on iOS WebKit (#4781)', async () => {
    const winTarget = new FakeEventTarget();
    const docTarget = new FakeEventTarget();
    const fake = createFakeApp();

    let state: 'suspended' | 'running' | 'closed' = 'suspended';
    let allowUnlock = false;
    let resumeCalls = 0;
    const fakeCtx = {
      get state() {
        return state;
      },
      resume() {
        resumeCalls += 1;
        if (allowUnlock) state = 'running';
        return Promise.resolve();
      },
      close() {
        state = 'closed';
        return Promise.resolve();
      },
    } as unknown as BaseAudioContext;

    const director = createAudioDirector({ context: fakeCtx });
    let musicUnlockCalls = 0;
    const ctrl = attachAudioDirector(fake.app, {
      director,
      win: winTarget as unknown as Window & Record<string, unknown>,
      doc: docTarget as unknown as Document,
      storage: null,
      pollMs: 0,
      lightMod: null,
      initialGestureUnlocked: true,
      createMusic: () =>
        ({
          profile: {
            seed: 1,
            scale: 'dorian',
            rootHz: 220,
            baseIntervalS: 8,
            padWarmth: 0.5,
            brightness: 0.5,
          },
          params: {},
          unlocked: false,
          unlock: () => {
            musicUnlockCalls += 1;
          },
          setRing() {},
          setParams() {},
          setSeed() {},
          setMix() {},
          setMood() {},
          triggerBloom() {},
          setActive() {},
          stop() {},
          stats: async () => null,
        }) as unknown as ReturnType<
          NonNullable<NonNullable<Parameters<typeof attachAudioDirector>[1]>['createMusic']>
        >,
    });

    // Async initialGestureUnlocked outside user activation left context suspended -> retry listeners stay armed.
    await Promise.resolve();
    expect(resumeCalls).toBe(1);
    expect(musicUnlockCalls).toBe(1);
    expect(winTarget.listeners.get('touchend')?.size).toBe(1);
    expect(winTarget.listeners.get('click')?.size).toBe(1);

    // Subsequent pointerdown while still suspended retries without detaching.
    winTarget.emit('pointerdown');
    await Promise.resolve();
    expect(resumeCalls).toBe(2);
    expect(winTarget.listeners.get('touchend')?.size).toBe(1);

    // touchend succeeds -> state becomes 'running' and all four retry listeners detach cleanly.
    allowUnlock = true;
    winTarget.emit('touchend');
    await Promise.resolve();
    await Promise.resolve();
    expect(resumeCalls).toBe(3);
    expect(winTarget.listeners.get('pointerdown')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('touchend')?.size ?? 0).toBe(0);
    expect(winTarget.listeners.get('click')?.size ?? 0).toBe(0);
    // Only the Alt+Shift+D hotkey listener remains on keydown.
    expect(winTarget.listeners.get('keydown')?.size).toBe(1);

    ctrl.stop();
    expect(winTarget.listeners.get('keydown')?.size ?? 0).toBe(0);
    director.dispose();
  });

  it('hydrates stored mute, reacts to HUD arcward:audio-mute-change, and broadcasts on setMuted (#5012)', () => {
    const fake = createFakeApp();
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const doc = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: Event) {
        const ce = ev as CustomEvent<unknown>;
        dispatched.push({ type: ev.type, detail: ce.detail });
        for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
        return true;
      },
    } as unknown as Document;

    const storeMap = new Map<string, string>([['arcward.audio.muted.v1', 'muted']]);
    const storage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storeMap.set(k, v);
      },
    };
    const director = createAudioDirector({ context: null });

    const ctrl = attachAudioDirector(fake.app, {
      director,
      doc,
      win: null,
      storage,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
    });
    // Hydrates muted=true from arcward.audio.muted.v1 on boot.
    expect(ctrl.muted).toBe(true);
    expect(director.getMixState().muted).toBe(true);

    // HUD unmute event unmutes AudioDirector.
    doc.dispatchEvent({
      type: 'arcward:audio-mute-change',
      detail: { muted: false },
    } as unknown as Event);
    expect(ctrl.muted).toBe(false);
    expect(director.getMixState().muted).toBe(false);

    // Calling ctrl.setMuted(true) persists canonical key & broadcasts arcward:audio-mute-change.
    dispatched.length = 0;
    ctrl.setMuted(true);
    expect(ctrl.muted).toBe(true);
    expect(storeMap.get('arcward.audio.muted.v1')).toBe('muted');
    expect(
      dispatched.some(
        (d) =>
          d.type === 'arcward:audio-mute-change' &&
          (d.detail as { muted?: unknown })?.muted === true,
      ),
    ).toBe(true);

    ctrl.stop();
    expect(listeners.get('arcward:audio-mute-change')?.size ?? 0).toBe(0);
    director.dispose();
  });

  it('refreshes groundH during flight and silences ground biome audio when flying aloft (#5013)', () => {
    const spec = makeSpec();
    const fake = createFakeApp(spec);
    const redwoodAloft = buildRedwoodCanopySample({
      spec,
      pos: { ts0: 0, s: 0, u: 0, h: 120 },
      groundH: 15,
      aglM: 105,
      heightM: 120,
      daylight: 0.5,
      windSpeedMps: 4,
      gain: 0.6,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(redwoodAloft.canopyDensity).toBe(0);

    const estuaryAloft = buildTidalEstuarySample({
      spec: { ...spec, generator: 'mangrove-deltas-v1' },
      pos: { ts0: 0, s: 0, u: 0, h: 95 },
      groundH: 5,
      aglM: 90,
      heightM: 95,
      daylight: 0.5,
      windSpeedMps: 4,
      gain: 0.6,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(estuaryAloft.wetlandPresence).toBe(0);

    const lagoonAloft = buildCoralLagoonSample({
      spec: { ...spec, generator: 'coral-atoll-v1' },
      pos: { ts0: 0, s: 0, u: 0, h: 110 },
      groundH: 10,
      aglM: 100,
      heightM: 110,
      daylight: 0.5,
      windSpeedMps: 4,
      gain: 0.6,
      reducedMotion: false,
      monoAudio: false,
    });
    expect(lagoonAloft.lagoonPresence).toBe(0);

    // Flying from a 200 m mountain over a 0 m valley must refresh groundH even in fly mode
    // so AGL updates immediately from ~2 m to ~202 m instead of staying stale.
    let terrainH = 200;
    const director = createAudioDirector({ context: null });
    const ctrl = attachAudioDirector(fake.app, {
      director,
      doc: null,
      win: null,
      storage: null,
      pollMs: 0,
      lightMod: null,
      worldgenMod: {
        ringContext: () => ({}) as never,
        heightAt: () => terrainH,
      },
    });
    fake.emitSim('view', {
      pos: { ts0: 0, s: 0, u: 0, h: 202 },
      look: [0, 0],
      timeS: 100,
      mode: 'walk',
    });
    terrainH = 0;
    fake.emitSim('view', {
      pos: { ts0: 0, s: 25, u: 0, h: 202 },
      look: [0, 0],
      timeS: 101,
      mode: 'fly',
    });
    expect(ctrl.getStatus().habitat.aglM).toBeGreaterThanOrEqual(200);
    ctrl.stop();
    director.dispose();
  });

  it('keeps director.resume() synchronous on pointerdown while staggering post-unlock waves via scheduler.yield() (#5078)', async () => {
    const fake = createFakeApp(makeSpec());
    const winListeners = new Map<string, Set<EventListener>>();
    const win = {
      addEventListener(type: string, fn: EventListener) {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        winListeners.get(type)?.delete(fn);
      },
    } as unknown as Window & Record<string, unknown>;

    let yieldCalls = 0;
    const pendingYields: Array<() => void> = [];
    vi.stubGlobal('AudioWorkletNode', function FakeAudioWorkletNode() {});
    vi.stubGlobal('scheduler', {
      yield: () => {
        yieldCalls += 1;
        return new Promise<void>((resolve) => {
          pendingYields.push(resolve);
        });
      },
    });

    try {
      const director = createAudioDirector({ context: null });
      const resumeSpy = vi.spyOn(director, 'resume');
      const ctrl = attachAudioDirector(fake.app, {
        director,
        doc: null,
        win,
        storage: null,
        pollMs: 0,
        lightMod: null,
        worldgenMod: null,
      });

      const pointerListeners = [...(winListeners.get('pointerdown') ?? [])];
      expect(pointerListeners.length).toBeGreaterThanOrEqual(1);
      for (const fn of pointerListeners) {
        fn({ type: 'pointerdown' } as Event);
      }

      // director.resume() must remain synchronous inside the user gesture tick,
      // while subsystem/engine creation defers across scheduler.yield().
      expect(resumeSpy).toHaveBeenCalledTimes(1);
      expect(ctrl.getStatus().unlocked).toBe(true);
      expect(yieldCalls).toBe(1);

      // Flush the initial startSubsystems wave -> schedules the staggered engine waves.
      pendingYields.shift()?.();
      for (let i = 0; i < 6; i++) await Promise.resolve();
      expect(yieldCalls).toBeGreaterThanOrEqual(2);

      // Stopping mid-stagger cancels remaining queued waves without errors.
      ctrl.stop();
      while (pendingYields.length > 0) {
        pendingYields.shift()?.();
        for (let i = 0; i < 4; i++) await Promise.resolve();
      }
      director.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps every ambient bed & cue base gain within subtle mix ceilings (#5231)', () => {
    const ambientBeds = [
      AUDIO_DIRECTOR_MUSIC_BASE_GAIN,
      AUDIO_DIRECTOR_HABITAT_BASE_GAIN,
      AUDIO_DIRECTOR_BIOME_BASE_GAIN,
      AUDIO_DIRECTOR_WATER_BASE_GAIN,
      AUDIO_DIRECTOR_CYLINDER_BASE_GAIN,
      AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN,
      AUDIO_DIRECTOR_GLACIER_BASE_GAIN,
      AUDIO_DIRECTOR_DESERT_BASE_GAIN,
      AUDIO_DIRECTOR_SHELTER_BASE_GAIN,
      AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN,
      AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN,
      AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN,
      AUDIO_DIRECTOR_AURORA_CHOIR_BASE_GAIN,
      AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN,
      AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN,
      AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN,
      AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN,
    ];
    for (const gain of ambientBeds) {
      expect(gain).toBeGreaterThanOrEqual(0.1);
      expect(gain).toBeLessThanOrEqual(0.2);
    }

    const interactiveCues = [
      AUDIO_DIRECTOR_BEACON_BASE_GAIN,
      AUDIO_DIRECTOR_TRAVERSAL_BASE_GAIN,
      AUDIO_DIRECTOR_MAGLEV_BASE_GAIN,
      AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN,
      AUDIO_DIRECTOR_STORM_BASE_GAIN,
    ];
    for (const gain of interactiveCues) {
      expect(gain).toBeGreaterThanOrEqual(0.2);
      expect(gain).toBeLessThanOrEqual(0.32);
    }
  });

  it('cross-ducks generative music and ambient director beds by 40% when audio-soundscape is active (#6305)', () => {
    expect(AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK).toBeCloseTo(0.6, 5);
    expect(AUDIO_DIRECTOR_ACTIVE_ATTR).toBe('data-arcward-audio-director');

    const now = 20_000;
    const winTarget = new FakeEventTarget() as unknown as Window & Record<string, unknown>;
    const docTarget = new FakeEventTarget();
    const fake = createFakeApp();
    const fakeCtx = {
      state: 'running',
      currentTime: 0,
      destination: { label: 'dest' },
      createGain: () => ({
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      }),
      resume: async () => {},
      close: async () => {},
    } as unknown as BaseAudioContext;
    const director = createAudioDirector({ context: fakeCtx, nowMs: () => now });
    const biomeGains: number[] = [];

    const ctrl = attachAudioDirector(fake.app, {
      director,
      win: winTarget,
      doc: docTarget as unknown as Document,
      storage: null,
      nowMs: () => now,
      pollMs: 0,
      lightMod: null,
      worldgenMod: null,
      initialGestureUnlocked: true,
      startBiome: (_ctx, _dest, options) => {
        const cur = { ...emptyBiomeAmbienceSample(), ...options.initialSample };
        const targets = computeBiomeAmbienceTargets(cur);
        if (typeof options.initialSample?.gain === 'number') {
          biomeGains.push(options.initialSample.gain);
        }
        return {
          ready: Promise.resolve(),
          sample: cur,
          targets,
          setSample(sample) {
            if (typeof sample.gain === 'number') biomeGains.push(sample.gain);
            return targets;
          },
          reset() {},
          stats: async () => ({
            blocks: 0,
            activeChirps: 0,
            coastalEnv: 0,
            canopyEnv: 0,
            alpineEnv: 0,
            axialEnv: 0,
            peakAbs: 0,
          }),
          stop() {},
        };
      },
    });

    // Standalone baseline (`1.0x`): neither music nor biome is cross-ducked.
    expect(ctrl.music.params.gain).toBeCloseTo(AUDIO_DIRECTOR_MUSIC_BASE_GAIN, 4);
    expect(biomeGains.at(-1)).toBeCloseTo(AUDIO_DIRECTOR_BIOME_BASE_GAIN, 4);

    // Live audio-soundscape activation applies 0.6x (-40%) to music and biome while keeping category gain un-doubled.
    docTarget.emit(AUDIO_SOUNDSCAPE_STATE_EVENT, { active: true });
    expect(ctrl.music.params.gain).toBeCloseTo(
      AUDIO_DIRECTOR_MUSIC_BASE_GAIN * AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK,
      4,
    );
    expect(biomeGains.at(-1)).toBeCloseTo(
      AUDIO_DIRECTOR_BIOME_BASE_GAIN * AUDIO_DIRECTOR_WITH_SOUNDSCAPE_DUCK,
      4,
    );
    expect(director.getMixState().categories.ambience).toBeCloseTo(
      DEFAULT_CATEGORY_GAINS.ambience,
      4,
    );

    docTarget.emit(AUDIO_SOUNDSCAPE_STATE_EVENT, { active: false });
    expect(ctrl.music.params.gain).toBeCloseTo(AUDIO_DIRECTOR_MUSIC_BASE_GAIN, 4);

    ctrl.stop();
    expect(docTarget.listeners.get(AUDIO_SOUNDSCAPE_STATE_EVENT)?.size ?? 0).toBe(0);
    director.dispose();
  });

  it('shares one AudioContext across attachAudioDirector and createAudioGestureUnlock in both mount orders (#6334)', async () => {
    const fake = createFakeApp();
    let ctorCalls = 0;
    let closeCalls = 0;
    class SharedDirectorFakeCtx {
      state = 'suspended';
      destination = {};
      createGain() {
        return { gain: { value: 1 }, connect() {}, disconnect() {} };
      }
      resume(): Promise<void> {
        this.state = 'running';
        return Promise.resolve();
      }
      close(): Promise<void> {
        closeCalls += 1;
        this.state = 'closed';
        return Promise.resolve();
      }
      constructor() {
        ctorCalls += 1;
      }
    }

    const stubMusic = (): AmbientMusicController =>
      ({
        profile: {
          ringKey: 'k',
          scale: [220],
          tempoBpm: 60,
          filterHz: 800,
          shimmer: 0.2,
        },
        params: {
          gain: 0,
          mono: false,
          windIntensity: 0,
          enclosure: 0,
          daylight: 1,
          eclipse: 0,
          duck: 1,
        },
        unlocked: false,
        setRing() {},
        setParams() {},
        unlock() {},
        triggerBloom() {},
        stats: () => ({ activeVoices: 0, blooms: 0 }),
        stop() {},
      }) as unknown as AmbientMusicController;

    const winTarget = new FakeEventTarget();
    let ctrlA: ReturnType<typeof attachAudioDirector> | null = null;
    let ctrlB: ReturnType<typeof attachAudioDirector> | null = null;

    try {
      vi.stubGlobal('window', winTarget);
      vi.stubGlobal('AudioContext', SharedDirectorFakeCtx);
      resetSharedAudioDirector(true);

      // Order A: user clicks before attachAudioDirector mounts (production LoAF scenario).
      const gA = createAudioGestureUnlock('flag.audio-soundscape');
      let borrowedA: AudioContext | null = null;
      gA.onUnlock(() => {
        borrowedA = gA.takeContext();
      });
      winTarget.emit('pointerdown');
      expect(ctorCalls).toBe(1);
      await vi.waitFor(() => {
        expect(borrowedA).toBeInstanceOf(SharedDirectorFakeCtx);
      });

      ctrlA = attachAudioDirector(fake.app, {
        win: winTarget as unknown as Window & Record<string, unknown>,
        doc: null,
        storage: null,
        pollMs: 0,
        lightMod: null,
        worldgenMod: null,
        createMusic: stubMusic,
      });
      // audio-director reuses the already-unlocked gesture AudioContext (0 extra ctors).
      expect(ctorCalls).toBe(1);

      releaseUnlockedAudioContext(borrowedA, gA);
      gA.dispose();
      expect(closeCalls).toBe(0);

      ctrlA.stop();
      ctrlA = null;
      expect(closeCalls).toBe(1);

      // Order B: attachAudioDirector mounts before user clicks, then gesture unlock reuses director's context.
      resetSharedAudioDirector(true);
      ctorCalls = 0;
      closeCalls = 0;

      ctrlB = attachAudioDirector(fake.app, {
        win: winTarget as unknown as Window & Record<string, unknown>,
        doc: null,
        storage: null,
        pollMs: 0,
        lightMod: null,
        worldgenMod: null,
        createMusic: stubMusic,
      });
      expect(ctorCalls).toBe(1);

      const gB = createAudioGestureUnlock('flag.audio-stings');
      let borrowedB: AudioContext | null = null;
      gB.onUnlock(() => {
        borrowedB = gB.takeContext();
      });
      // Still pre-gesture: soundscape/stings callback must wait for user activation.
      expect(borrowedB).toBeNull();

      winTarget.emit('pointerdown');
      expect(ctorCalls).toBe(1);
      await vi.waitFor(() => {
        expect(borrowedB).toBeInstanceOf(SharedDirectorFakeCtx);
      });

      ctrlB.stop();
      ctrlB = null;
      expect(closeCalls).toBe(0);

      releaseUnlockedAudioContext(borrowedB, gB);
      gB.dispose();
      expect(closeCalls).toBe(1);
    } finally {
      ctrlA?.stop();
      ctrlB?.stop();
      resetSharedAudioDirector(true);
      vi.unstubAllGlobals();
    }
  });
});
