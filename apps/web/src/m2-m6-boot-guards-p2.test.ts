import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App } from './app.ts';
import { shouldIgnoreBuildingHotkey } from './building/boot.ts';
import { attachDiggingBridge, shouldIgnoreDiggingHotkey } from './digging/boot.ts';
import type { DiggingStore } from './digging/store.ts';
import { attachEchoStones, shouldIgnoreEchoStoneHotkey } from './echo-stones/boot.ts';
import type { EchoStoneStore } from './echo-stones/store.ts';
import { shouldIgnorePresenceHotkey } from './presence/boot.ts';
import { shouldIgnoreThermalsHotkey } from './thermals/boot.ts';
import { shouldIgnoreTransitHotkey } from './transit/boot.ts';

function makeSpec(): RingSpec {
  return {
    gen: 'test',
    name: 'amber-reach',
    seed: 1n,
    ringClass: 'small',
    radiusM: 5_006_582,
    widthM: 320_000,
    circumferenceM: 31_457_280,
    gravityG: 1,
    spinMps: 7_002,
    rotationS: 4_493,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 86_400, phase: 0 } },
    oceanFraction: 0.5,
    atmosphere: { density: 1, tintRGB: [0.55, 0.78, 1], haze: 0.25 },
    condition: 'pristine',
    rimWallHeightM: 102_000,
  };
}

function makeFakeApp(): App {
  return {
    spec: makeSpec(),
    readLiveView: () => null,
    readCurrentView: () => null,
    exitPointerLock: () => {},
  } as unknown as App;
}

function makeStubDoc(overrides: Record<string, unknown> = {}): Document {
  return {
    activeElement: null,
    documentElement: { classList: { contains: () => false } },
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    ...overrides,
  } as unknown as Document;
}

describe('M2-M6 Part 2 hotkey IME/modal/Shadow DOM & teardown guards (#1644, #1844)', () => {
  it('fixes digging & thermals undefined !== null querySelector bug on minimal docs and guards IME/Shadow DOM/modals', () => {
    const minimalDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;

    const diggingKey = {
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 81,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      code: 'KeyQ',
      target: null,
    } as unknown as KeyboardEvent;

    const thermalKey = { ...diggingKey, keyCode: 76, code: 'KeyL' } as unknown as KeyboardEvent;

    expect(shouldIgnoreDiggingHotkey(diggingKey, minimalDoc)).toBe(false);
    expect(shouldIgnoreThermalsHotkey(thermalKey, minimalDoc)).toBe(false);

    // keyCode 229 & isComposing
    expect(
      shouldIgnoreDiggingHotkey({ ...diggingKey, keyCode: 229 } as KeyboardEvent, minimalDoc),
    ).toBe(true);
    expect(
      shouldIgnoreThermalsHotkey({ ...thermalKey, isComposing: true } as KeyboardEvent, minimalDoc),
    ).toBe(true);

    // Shadow DOM composedPath()[0] editable input & throwing composedPath isolation
    const shadowInput = { tagName: 'INPUT', type: 'text' };
    expect(
      shouldIgnoreDiggingHotkey(
        { ...diggingKey, composedPath: () => [shadowInput] } as unknown as KeyboardEvent,
        minimalDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreThermalsHotkey(
        { ...thermalKey, composedPath: () => [shadowInput] } as unknown as KeyboardEvent,
        minimalDoc,
      ),
    ).toBe(true);

    // [aria-modal="true"]:not([hidden]) & throwing querySelector fall-through
    const modalDoc = makeStubDoc({
      querySelector: (s: string) => (s === '[aria-modal="true"]:not([hidden])' ? {} : null),
    });
    expect(shouldIgnoreDiggingHotkey(diggingKey, modalDoc)).toBe(true);
    expect(shouldIgnoreThermalsHotkey(thermalKey, modalDoc)).toBe(true);

    const throwingDoc = makeStubDoc({
      querySelector: () => {
        throw new Error('selector failure');
      },
    });
    expect(shouldIgnoreDiggingHotkey(diggingKey, throwingDoc)).toBe(false);
    expect(shouldIgnoreThermalsHotkey(thermalKey, throwingDoc)).toBe(false);
  });

  it('hardens building, echo-stones, presence, and transit across IME 229, Shadow DOM, aria-modal, and throwing selectors', () => {
    const cleanDoc = makeStubDoc();
    const modalDoc = makeStubDoc({
      querySelector: (s: string) => (s === '[aria-modal="true"]:not([hidden])' ? {} : null),
    });
    const cleanClassThrowingDoc = makeStubDoc({
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => {
        throw new Error('boom');
      },
    });
    const shadowTextarea = { tagName: 'TEXTAREA' };

    const shiftB = {
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 66,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: true,
      code: 'KeyB',
      target: null,
    } as unknown as KeyboardEvent;

    const keyN = { ...shiftB, shiftKey: false, code: 'KeyN', keyCode: 78 } as KeyboardEvent;
    const keyU = { ...shiftB, shiftKey: false, code: 'KeyU', keyCode: 85 } as KeyboardEvent;
    const keyZ = { ...shiftB, shiftKey: false, code: 'KeyZ', keyCode: 90 } as KeyboardEvent;

    expect(shouldIgnoreBuildingHotkey(shiftB, cleanDoc)).toBe(false);
    expect(shouldIgnoreBuildingHotkey({ ...shiftB, keyCode: 229 } as KeyboardEvent, cleanDoc)).toBe(
      true,
    );
    expect(
      shouldIgnoreBuildingHotkey(
        { ...shiftB, composedPath: () => [shadowTextarea] } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(true);
    expect(shouldIgnoreBuildingHotkey(shiftB, modalDoc)).toBe(true);
    expect(shouldIgnoreBuildingHotkey(shiftB, cleanClassThrowingDoc)).toBe(true);

    expect(shouldIgnoreEchoStoneHotkey(keyN, cleanDoc)).toBe(false);
    expect(shouldIgnoreEchoStoneHotkey({ ...keyN, keyCode: 229 } as KeyboardEvent, cleanDoc)).toBe(
      true,
    );
    expect(
      shouldIgnoreEchoStoneHotkey(
        { ...keyN, composedPath: () => [shadowTextarea] } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(true);
    expect(shouldIgnoreEchoStoneHotkey(keyN, modalDoc)).toBe(true);

    expect(shouldIgnorePresenceHotkey(keyU, cleanDoc)).toBe(false);
    expect(shouldIgnorePresenceHotkey({ ...keyU, keyCode: 229 } as KeyboardEvent, cleanDoc)).toBe(
      true,
    );
    expect(shouldIgnorePresenceHotkey(keyU, cleanClassThrowingDoc)).toBe(true);
    expect(
      shouldIgnorePresenceHotkey(
        {
          ...keyU,
          composedPath: () => {
            throw new Error('path error');
          },
        } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(false);

    expect(shouldIgnoreTransitHotkey(keyZ, cleanDoc)).toBe(false);
    expect(shouldIgnoreTransitHotkey({ ...keyZ, keyCode: 229 } as KeyboardEvent, cleanDoc)).toBe(
      true,
    );
    expect(
      shouldIgnoreTransitHotkey(
        {
          ...keyZ,
          composedPath: () => {
            throw new Error('path error');
          },
        } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(false);
  });

  it('swallows rejected store.flush() promises during stop() across digging and echo-stones', async () => {
    const app = makeFakeApp();
    const doc = makeStubDoc();
    const win = {
      location: { origin: 'https://arcward.app', pathname: '/r/amber-reach', search: '', hash: '' },
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as Window;

    const rejectingDiggingStore: DiggingStore = {
      backend: () => 'memory',
      load: vi.fn(async () => null),
      save: vi.fn(),
      flush: vi.fn(async () => {
        throw new Error('flush failed');
      }),
      dispose: vi.fn(),
    };
    const digging = attachDiggingBridge(app, {
      doc,
      win,
      store: rejectingDiggingStore,
      mountHud: false,
    });
    digging.stop();

    const rejectingEchoStore: EchoStoneStore = {
      backend: () => 'memory',
      load: vi.fn(async () => null),
      save: vi.fn(),
      flush: vi.fn(async () => {
        throw new Error('flush failed');
      }),
      dispose: vi.fn(),
    };
    const echo = attachEchoStones(app, { doc, win, store: rejectingEchoStore });
    echo.stop();

    await Promise.resolve();
    await Promise.resolve();
    expect(rejectingDiggingStore.flush).toHaveBeenCalledTimes(1);
    expect(rejectingEchoStore.flush).toHaveBeenCalledTimes(1);
  });
});
