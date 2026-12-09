import type { RingPos, SimToMain } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  AUDIO_SOUNDSCAPE_CUE_EVENT,
  type AudioCaptionCue,
  discoverPanels,
  ECHO_STONES_DATASET_KEY,
  mountUi,
  type UiApi,
} from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachEchoStones, type EchoStonesController } from '../echo-stones/boot.ts';
import { createEchoStoneStore } from '../echo-stones/store.ts';

let activeRoot: HTMLElement | null = null;
let activeUi: { destroy(): void } | null = null;
let activeCtrl: EchoStonesController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  activeUi?.destroy();
  activeUi = null;
  activeRoot?.remove();
  activeRoot = null;
  document.documentElement.classList.remove('aw-clean');
  delete document.documentElement.dataset[ECHO_STONES_DATASET_KEY];
});

function createFakeApp(initialPos: RingPos) {
  const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
  const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
  let currentPos = { ...initialPos };
  let currentTick = 1200;
  let currentTimeS = 20;
  let exitLockCalls = 0;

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
    readLiveView: () => ({ tick: currentTick, pos: currentPos, look: [0, 0] }),
    readCurrentView: () => ({ pos: currentPos, look: [0, 0], timeS: currentTimeS, mode: 'walk' }),
    onRingChange: () => () => {},
    exitPointerLock: () => {
      exitLockCalls++;
    },
  };

  return {
    app,
    spec,
    getExitLockCalls: () => exitLockCalls,
    moveTo(pos: RingPos, timeS: number) {
      currentPos = { ...pos };
      currentTimeS = timeS;
      currentTick = Math.floor(timeS * 60);
      for (const cb of viewListeners) {
        cb({ v: 1, type: 'view', pos: currentPos, look: [0, 0], timeS, mode: 'walk' });
      }
    },
  };
}

function createFakeUiApi(harness: ReturnType<typeof createFakeApp>): UiApi {
  return {
    presets: [{ id: 'ringlet', name: 'Ringlet' }],
    initial: {
      ring: {
        name: harness.spec.name,
        ringClass: 'ringlet',
        radiusM: harness.spec.radiusM,
        circumferenceM: harness.spec.circumferenceM,
        widthM: harness.spec.widthM,
        dayLengthS: 1440,
        gravityG: harness.spec.gravityG,
      },
      address: harness.app.address,
      dayFraction: 0.3,
      timeScale: 1,
      mode: 'walk',
      survey: null,
    },
    dev: false,
    setTimeScale() {},
    setTimeOfDay() {},
    setMode() {},
  };
}

describe('flags/echo-stones end-to-end (Chromium)', () => {
  it('handles boot-before-mountUi READY replay, KeyN composer placement, explicit Play transcript + caption cue, and persistence reload round-trip', async () => {
    const sharedStore = createEchoStoneStore({
      getOpfsRoot: null,
      indexedDB: null,
      eventTarget: null,
      debounceMs: 0,
    });
    const harness = createFakeApp({ ts0: 2, s: 15, u: 0, h: 2 });

    // 1. Boot controller BEFORE mountUi to exercise #959 async ECHO_STONES_READY_EVENT handshake!
    activeCtrl = attachEchoStones(harness.app, {
      store: sharedStore,
      policyStorage: null,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 0 },
    });
    await activeCtrl.ready;

    // 2. Mount UI after boot — panel must immediately activate & receive state without extra nudge
    const root = document.createElement('div');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.width = '1280px';
    root.style.height = '720px';
    document.body.append(root);
    activeRoot = root;

    const echoPanel = discoverPanels().find((p) => p.id === 'echo-stones');
    expect(echoPanel).toBeDefined();
    activeUi = mountUi(root, createFakeUiApi(harness), {
      panels: echoPanel ? [echoPanel] : [],
    });

    const panelEl = root.querySelector<HTMLElement>('.aw-p-echo-stones');
    expect(panelEl?.hidden).toBe(false);

    // 3. KeyN opens the composer <dialog> and exits pointer lock
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyN', bubbles: true, cancelable: true }),
    );
    const dialog = root.querySelector<HTMLDialogElement>('.aw-echo-dialog');
    expect(dialog?.open).toBe(true);
    expect(harness.getExitLockCalls()).toBe(1);

    // 4. Select reed + mystery, place stone, close dialog
    dialog?.querySelector<HTMLButtonElement>('button[data-timbre="reed"]')?.click();
    dialog?.querySelector<HTMLButtonElement>('button[data-cadence="mystery"]')?.click();
    dialog?.querySelector<HTMLButtonElement>('button[data-action="place"]')?.click();
    dialog?.close();

    expect(root.querySelector('.aw-echo-badge')?.textContent).toBe('1/24');

    // 5. Proximity pill appears in press-to-play mode (not auto-playing), clicking Play emits transcript + directional cue
    const cues: AudioCaptionCue[] = [];
    const onCue = (e: Event) => cues.push((e as CustomEvent<AudioCaptionCue>).detail);
    document.addEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, onCue);
    try {
      const prox = root.querySelector<HTMLElement>('.aw-echo-proximity');
      expect(prox?.hidden).toBe(false);
      expect(prox?.getAttribute('data-playing')).toBe('false');

      prox?.querySelector<HTMLButtonElement>('button[data-action="toggle-play"]')?.click();
      expect(prox?.getAttribute('data-playing')).toBe('true');
      expect(prox?.querySelector('.aw-echo-transcript')?.textContent).toContain('Overlook');
      expect(cues.length).toBe(1);
      expect(cues[0]?.kind).toBe('echo-stone');
    } finally {
      document.removeEventListener(AUDIO_SOUNDSCAPE_CUE_EVENT, onCue);
    }

    // 6. Flush, tear down controller, and re-attach against same store -> placed stone survives reload!
    await activeCtrl.flush();
    activeCtrl.stop();
    activeCtrl = attachEchoStones(harness.app, {
      store: sharedStore,
      policyStorage: null,
      initialSpawnAnchor: { ts0: 0, s: 0, u: 0, h: 0 },
    });
    await activeCtrl.ready;
    expect(root.querySelector('.aw-echo-badge')?.textContent).toBe('1/24');
    sharedStore.dispose();
  });
});
