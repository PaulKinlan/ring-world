import type {
  EchoCadence,
  EchoStonePlayer,
  EchoStoneTriggerRequest,
  EchoTimbre,
} from '@arcward/audio';
import type { RingPos, SimToMain } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  type AudioCaptionCue,
  ECHO_STONES_ACTION_EVENT,
  ECHO_STONES_EVENT,
  type EchoStonesActionDetail,
  type EchoStonesPanelDetail,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { AUDIO_A11Y_CHANGE_EVENT } from '../audio/a11y-bridge.ts';
import {
  attachEchoStones,
  ECHO_STONE_BASE_VOLUME,
  shouldIgnoreEchoStoneHotkey,
} from '../echo-stones/boot.ts';
import { createEchoStoneStore } from '../echo-stones/store.ts';
import echoStonesFlag, { ECHO_STONES_FLAG } from './echo-stones.ts';

class FakeEventTarget extends EventTarget {
  documentElement = {
    dataset: {} as Record<string, string>,
    classList: { contains: () => false },
  };
  activeElement: Element | null = null;
  querySelector(): Element | null {
    return null;
  }
}

function makeFakePlayer() {
  const calls: string[] = [];
  const spatialUpdates: Array<Record<string, unknown>> = [];
  let playing = false;
  let disposed = false;
  const frame = () => ({
    duckGain: playing ? 0.42 : 1,
    humLevel: 0.01,
    activeProgress: 0.2,
    direction: 'center' as const,
  });
  const player: EchoStonePlayer = {
    ready: Promise.resolve(),
    get isPlaying() {
      return playing;
    },
    get activeStrikeCount() {
      return 0;
    },
    get disposed() {
      return disposed;
    },
    warmup: () => Promise.resolve(),
    preview(first: EchoStoneTriggerRequest | EchoTimbre, cadence?: EchoCadence) {
      const t = typeof first === 'string' ? first : first.timbre;
      const c = typeof first === 'string' ? (cadence ?? 'beacon') : first.cadence;
      calls.push(`preview:${t}:${c}`);
    },
    play(first: EchoStoneTriggerRequest | EchoTimbre, cadence?: EchoCadence) {
      playing = true;
      const t = typeof first === 'string' ? first : first.timbre;
      const c = typeof first === 'string' ? (cadence ?? 'beacon') : first.cadence;
      calls.push(`play:${t}:${c}`);
    },
    strike() {
      return { id: 0, active: false, release() {} };
    },
    release() {},
    stop() {
      playing = false;
      calls.push('stop');
    },
    updateSpatial(params) {
      spatialUpdates.push({ ...params });
      return frame();
    },
    setVolume(v: number) {
      calls.push(`vol:${v.toFixed(2)}`);
    },
    getOutputLatencyMs: () => 0,
    getDuckGain: () => (playing ? 0.42 : 1),
    getFrame: () => frame(),
    dispose() {
      disposed = true;
      playing = false;
      calls.push('dispose');
    },
  };
  return { player, calls, spatialUpdates };
}

function makeFakeApp(initialPos: RingPos) {
  const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
  const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
  let pos = { ...initialPos };
  let yaw = 0;
  let timeS = 20;
  let tick = 1200;

  const app: Pick<
    App,
    | 'spec'
    | 'sim'
    | 'address'
    | 'readLiveView'
    | 'readCurrentView'
    | 'onRingChange'
    | 'exitPointerLock'
  > = {
    spec,
    sim: {
      on(type: string, cb: (m: never) => void) {
        if (type === 'view') {
          viewListeners.add(cb as (m: Extract<SimToMain, { type: 'view' }>) => void);
          return () =>
            viewListeners.delete(cb as (m: Extract<SimToMain, { type: 'view' }>) => void);
        }
        return () => {};
      },
      send() {},
    } as unknown as NonNullable<App['sim']>,
    address: { ring: spec.name, overrides: { ringClass: 'ringlet' }, flags: ['echo-stones'] },
    readLiveView: () => ({ tick, pos, look: [yaw, 0] }),
    readCurrentView: () => ({ pos, look: [yaw, 0], timeS, mode: 'walk' }),
    onRingChange: () => () => {},
    exitPointerLock: vi.fn(),
  };

  return {
    app,
    moveTo(nextPos: RingPos, nextTimeS: number, nextYaw = 0) {
      pos = { ...nextPos };
      yaw = nextYaw;
      timeS = nextTimeS;
      tick = Math.floor(nextTimeS * 60);
      for (const cb of viewListeners) {
        cb({ v: 1, type: 'view', pos, look: [yaw, 0], timeS, mode: 'walk' });
      }
    },
  };
}

describe('flags/echo-stones', () => {
  it('registers flag metadata matching docs/tasks/audio-echo-stones.md', () => {
    expect(ECHO_STONES_FLAG).toBe('echo-stones');
    expect(echoStonesFlag.name).toBe('echo-stones');
    expect(echoStonesFlag.task).toBe('audio-echo-stones');
  });

  it('guards KeyN against modifiers, repeat, editable inputs, open dialogs, and .aw-clean', () => {
    const baseDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
    } as unknown as Document;

    const cleanEvent = {
      defaultPrevented: false,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
    } as unknown as KeyboardEvent;

    expect(shouldIgnoreEchoStoneHotkey(cleanEvent, baseDoc)).toBe(false);
    expect(shouldIgnoreEchoStoneHotkey({ ...cleanEvent, repeat: true }, baseDoc)).toBe(true);
    expect(shouldIgnoreEchoStoneHotkey({ ...cleanEvent, ctrlKey: true }, baseDoc)).toBe(true);
    expect(shouldIgnoreEchoStoneHotkey({ ...cleanEvent, metaKey: true }, baseDoc)).toBe(true);
    expect(
      shouldIgnoreEchoStoneHotkey(
        { ...cleanEvent, target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget },
        baseDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreEchoStoneHotkey(cleanEvent, {
        ...baseDoc,
        querySelector: (sel: string) => (sel === 'dialog[open]' ? ({} as Element) : null),
      } as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreEchoStoneHotkey(cleanEvent, {
        ...baseDoc,
        documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      } as unknown as Document),
    ).toBe(true);
  });

  it('defaults to press-to-play (never auto-playing nearby), emits directional captions on play, and stops beyond 64 m', async () => {
    const doc = new FakeEventTarget() as unknown as Document;
    const win = new EventTarget() as unknown as Window;
    const { player, calls, spatialUpdates } = makeFakePlayer();
    const store = createEchoStoneStore({ getOpfsRoot: null, indexedDB: null, eventTarget: null });
    const harness = makeFakeApp({ ts0: 2, s: 10, u: 0, h: 2 });

    const panels: EchoStonesPanelDetail[] = [];
    const cues: AudioCaptionCue[] = [];
    doc.addEventListener(ECHO_STONES_EVENT, (e) => {
      panels.push((e as CustomEvent<EchoStonesPanelDetail>).detail);
    });
    doc.addEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, (e) => {
      cues.push((e as CustomEvent<AudioCaptionCue>).detail);
    });

    const ctrl = attachEchoStones(harness.app, {
      doc,
      win,
      store,
      player,
      policyStorage: null,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 0 },
    });

    try {
      await ctrl.ready;
      expect(ctrl.getPolicy()).toBe('manual');

      // Place an Echo-Stone via UI action event
      doc.dispatchEvent(
        new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, {
          detail: {
            type: 'place',
            timbre: 'brass',
            cadence: 'wonder',
            phrase: { direction: 'spinward', subject: 'water', distance: '40m', glyph: 'wave' },
          },
        }),
      );

      // Walk away and walk back within 20 m -> MUST NOT auto-play in default 'manual' mode,
      // while spatial proximity hum activates (`active: true`) inside 48 m and silences beyond!
      harness.moveTo({ ts0: 2, s: 90, u: 0, h: 2 }, 30);
      expect(spatialUpdates.at(-1)?.active).toBe(false);
      harness.moveTo({ ts0: 2, s: 25, u: -10, h: 2 }, 35);
      expect(calls.some((c) => c.startsWith('play:'))).toBe(false);
      expect(spatialUpdates.at(-1)?.active).toBe(true);
      expect(spatialUpdates.at(-1)?.timbre).toBe('brass');
      expect(spatialUpdates.at(-1)?.cadence).toBe('wonder');

      // Explicit press-to-play starts audio & emits directional cue onto AUDIO_SOUNDSCAPE_CUE_EVENT
      const stoneId = panels.at(-1)?.nearest?.id;
      expect(stoneId).toBeTruthy();
      expect(ctrl.playStone(stoneId as string)).toBe(true);
      expect(calls).toContain('play:brass:wonder');
      expect(cues.length).toBe(1);
      expect(cues[0]?.kind).toBe('echo-stone');
      expect(cues[0]?.direction).toBe('right');
      expect(cues[0]?.label).toContain('Fresh water');

      // Walking past 64 m audible range stops playback cleanly
      harness.moveTo({ ts0: 3, s: 40, u: 0, h: 2 }, 36);
      expect(calls.at(-1)).toBe('stop');

      // Opt-in Auto-play triggers automatically when re-entering 48 m proximity
      ctrl.setPolicy('auto');
      expect(ctrl.getPolicy()).toBe('auto');
      harness.moveTo({ ts0: 2, s: 20, u: 0, h: 2 }, 40);
      expect(calls.filter((c) => c === 'play:brass:wonder').length).toBe(2);

      // Initial calmed volume is applied on attach even when effectsGain defaults to 1 (#6552)
      expect(ECHO_STONE_BASE_VOLUME).toBe(0.35);
      expect(calls[0]).toBe('vol:0.35');

      // Live ?flags=a11y-settings monoAudio + effectsGain updates player volume & mono spatial state (#1824)
      doc.dispatchEvent(
        new CustomEvent(AUDIO_A11Y_CHANGE_EVENT, {
          detail: { monoAudio: true, ambienceGain: 1, effectsGain: 0.4, uiGain: 1 },
        }),
      );
      expect(spatialUpdates.at(-1)?.mono).toBe(true);
      expect(calls).toContain(`vol:${(ECHO_STONE_BASE_VOLUME * 0.4).toFixed(2)}`);
    } finally {
      ctrl.stop();
      store.dispose();
    }
  });
});
