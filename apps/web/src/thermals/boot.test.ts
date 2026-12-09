import type { Feature, RingPos } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  RING_THERMALS_EVENT,
  RING_THERMALS_READY_EVENT,
  type RingThermalsHudDetail,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachRingThermals, shouldIgnoreThermalsHotkey, THERMALS_HUD_TOGGLE_KEY } from './boot.ts';

class FakeEventBus extends EventTarget {
  activeElement: Element | null = null;
  openDialog = false;
  cleanRoot = false;
  cleanUi = false;

  readonly documentElement = {
    classList: {
      contains: (cls: string) => cls === 'aw-clean' && this.cleanRoot,
    },
  };

  querySelector(sel: string): Element | null {
    if (sel === 'dialog[open]' && this.openDialog) return {} as Element;
    if (sel === '.aw-ui.aw-clean' && this.cleanUi) return {} as Element;
    return null;
  }
}

function fakeKeyEvent(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  let prevented = false;
  return {
    code: THERMALS_HUD_TOGGLE_KEY,
    get defaultPrevented() {
      return prevented || Boolean(overrides.defaultPrevented);
    },
    preventDefault() {
      prevented = true;
    },
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: { tagName: 'BODY', isContentEditable: false } as unknown as EventTarget,
    ...overrides,
  } as unknown as KeyboardEvent;
}

describe('thermals/boot (Node)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('guards KeyL against open dialogs, editable inputs, modifiers, repeat, and clean-view', () => {
    const doc = new FakeEventBus();
    const asDoc = doc as unknown as Document;

    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), asDoc)).toBe(false);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ repeat: true }), asDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ ctrlKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ metaKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ altKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ shiftKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent({ defaultPrevented: true }), asDoc)).toBe(true);

    doc.openDialog = true;
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), asDoc)).toBe(true);
    doc.openDialog = false;

    doc.cleanRoot = true;
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), asDoc)).toBe(true);
    doc.cleanRoot = false;

    doc.cleanUi = true;
    expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), asDoc)).toBe(true);
    doc.cleanUi = false;

    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
      doc.activeElement = { tagName, type: 'text', isContentEditable: false } as unknown as Element;
      expect(shouldIgnoreThermalsHotkey(fakeKeyEvent(), asDoc)).toBe(true);
    }
    doc.activeElement = null;

    expect(
      shouldIgnoreThermalsHotkey(
        fakeKeyEvent({
          target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget,
        }),
        asDoc,
      ),
    ).toBe(true);
  });

  it('samples deterministic spire lift at 10 Hz, replays on READY, toggles on KeyL, resets on ring change, and cleans up', () => {
    vi.useFakeTimers();
    const spec = ringSpecFromName('kulnon-berosrus', { ringClass: 'small' }).spec;
    const altSpec = ringSpecFromName('amber-reach', { ringClass: 'bishop' }).spec;

    const doc = new FakeEventBus();
    const win = new EventTarget();
    const dispatched: RingThermalsHudDetail[] = [];
    doc.addEventListener(RING_THERMALS_EVENT, (ev) => {
      dispatched.push((ev as CustomEvent<RingThermalsHudDetail>).detail);
    });

    const spirePos: RingPos = { ts0: 2, s: 100, u: 0, h: 10 };
    const spireFeature: Feature = {
      id: 1,
      kind: 'peak',
      pos: spirePos,
      score: 0.92,
      sizeM: 400,
      nameSeed: 1,
    };

    let currentPos: RingPos = { ts0: 2, s: 100, u: 0, h: 60 };
    let currentClockMs = 1_000;
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> = {
      spec,
      readLiveView: () => ({ tick: 10, pos: currentPos, look: [0, 0] }),
      readCurrentView: () => ({ pos: currentPos, look: [0, 0], timeS: 0, mode: 'walk' }),
      onRingChange: (cb) => {
        ringListeners.add(cb);
        return () => {
          ringListeners.delete(cb);
        };
      },
    };

    const ctrl = attachRingThermals(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      intervalMs: 100,
      getGroundHeightM: () => 10,
      featuresOverride: [spireFeature],
      nowMs: () => currentClockMs,
    });

    expect(ctrl.visible).toBe(true);
    expect(dispatched.length).toBe(1);
    expect(dispatched[0]?.active).toBe(true);
    expect(dispatched[0]?.source).toBe('spire');
    expect(dispatched[0]?.liftMps ?? 0).toBeGreaterThan(5);

    // Ready handshake replays the latest snapshot immediately (#959).
    doc.dispatchEvent(new CustomEvent(RING_THERMALS_READY_EVENT));
    expect(dispatched.length).toBe(2);
    expect(dispatched[1]?.source).toBe('spire');

    // Advancing 100 ms samples gliding motion & airspeed from consecutive poses.
    currentPos = { ts0: 2, s: 101.8, u: 0, h: 60.9 };
    currentClockMs += 100;
    vi.advanceTimersByTime(100);
    const latest = dispatched.at(-1);
    expect(latest?.gliding).toBe(true);
    expect(latest?.airspeedMps ?? 0).toBeGreaterThan(15);

    // KeyL toggles HUD visibility off and back on, while guarded KeyL in dialog is ignored.
    win.dispatchEvent(new CustomEvent('keydown') as unknown as Event); // wrong code ignored
    const keyEvent = fakeKeyEvent({ code: 'KeyL' });
    // Dispatch through EventTarget using a real Event with KeyL properties attached.
    const rawKey = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'KeyL',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
    });
    win.dispatchEvent(rawKey);
    expect(ctrl.visible).toBe(false);
    expect(dispatched.at(-1)?.visible).toBe(false);
    expect(keyEvent.code).toBe('KeyL');

    doc.openDialog = true;
    win.dispatchEvent(
      Object.assign(new Event('keydown', { cancelable: true }), {
        code: 'KeyL',
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    );
    expect(ctrl.visible).toBe(false);
    doc.openDialog = false;

    win.dispatchEvent(
      Object.assign(new Event('keydown', { cancelable: true }), {
        code: 'KeyL',
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    );
    expect(ctrl.visible).toBe(true);
    expect(dispatched.at(-1)?.visible).toBe(true);

    // Ring swap resets column cache and resamples on the new ring.
    for (const cb of ringListeners) {
      cb({
        spec: altSpec,
        address: {
          ring: altSpec.name,
          overrides: { ringClass: 'bishop' },
          flags: ['ring-thermals'],
        },
        spawn: currentPos,
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'small',
        toClass: 'bishop',
        keepView: false,
      });
    }
    expect(dispatched.at(-1)?.active).toBe(true);

    // stop() clears timer, removes listeners, and dispatches inactive snapshot.
    const countBeforeStop = dispatched.length;
    ctrl.stop();
    expect(dispatched.length).toBe(countBeforeStop + 1);
    expect(dispatched.at(-1)?.active).toBe(false);
    expect(dispatched.at(-1)?.visible).toBe(false);

    vi.advanceTimersByTime(500);
    expect(dispatched.length).toBe(countBeforeStop + 1);
  });
});
