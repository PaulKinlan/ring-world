import type { RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App } from './app.ts';
import { attachPhysicalArtifacts, shouldIgnoreArtifactHotkey } from './artifacts/boot.ts';
import type { ArtifactStore } from './artifacts/store.ts';
import { shouldIgnoreCairnHotkey } from './cairns/boot.ts';
import { shouldIgnoreGearHotkey, shouldIgnoreVisorHotkey } from './gear/bridge.ts';
import { attachFieldJournal, shouldIgnoreJournalHotkey } from './journal/boot.ts';
import type { FieldJournalStore } from './journal/store.ts';
import { attachWorldMarkings, shouldIgnoreMarkingsHotkey } from './world-markings/boot.ts';
import type { WorldMarkingStore } from './world-markings/store.ts';

function makeSpec(): RingSpec {
  return {
    gen: 'test',
    name: 'amber-reach',
    seed: 1n,
    ringClass: 'great',
    radiusM: 153_000_000_000,
    widthM: 1_600_000_000,
    circumferenceM: 961_327_352_043,
    gravityG: 1,
    spinMps: 1_225_000,
    rotationS: 784_757,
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

describe('M2-M6 runtime hotkey & teardown guards (#1644, #1844)', () => {
  it('fixes gear shouldIgnoreShiftHotkey when doc.querySelector is absent and guards IME/Shadow DOM/modals', () => {
    const minimalDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
    } as unknown as Document;

    const shiftG = {
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 71,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      code: 'KeyG',
      target: null,
    } as unknown as KeyboardEvent;

    const shiftV = { ...shiftG, code: 'KeyV', keyCode: 86 } as unknown as KeyboardEvent;

    expect(shouldIgnoreGearHotkey(shiftG, minimalDoc)).toBe(false);
    expect(shouldIgnoreVisorHotkey(shiftV, minimalDoc)).toBe(false);

    // keyCode 229 IME composition
    expect(shouldIgnoreGearHotkey({ ...shiftG, keyCode: 229 } as KeyboardEvent, minimalDoc)).toBe(
      true,
    );
    expect(
      shouldIgnoreVisorHotkey({ ...shiftV, isComposing: true } as KeyboardEvent, minimalDoc),
    ).toBe(true);

    // Shadow DOM editable target
    const shadowInput = { tagName: 'INPUT', type: 'text' };
    expect(
      shouldIgnoreGearHotkey(
        { ...shiftG, composedPath: () => [shadowInput] } as unknown as KeyboardEvent,
        minimalDoc,
      ),
    ).toBe(true);

    // [aria-modal="true"]:not([hidden]) & throwing querySelector fall-through
    const modalDoc = makeStubDoc({
      querySelector: (s: string) => (s === '[aria-modal="true"]:not([hidden])' ? {} : null),
    });
    expect(shouldIgnoreGearHotkey(shiftG, modalDoc)).toBe(true);

    const throwingDoc = makeStubDoc({
      querySelector: () => {
        throw new Error('boom');
      },
    });
    expect(shouldIgnoreGearHotkey(shiftG, throwingDoc)).toBe(false);
    expect(
      shouldIgnoreGearHotkey(
        { ...shiftG, target: shadowInput } as unknown as KeyboardEvent,
        throwingDoc,
      ),
    ).toBe(true);
  });

  it('guards artifacts, cairns, journal, and world-markings hotkeys across IME 229, Shadow DOM, aria-modal, and throwing querySelector', () => {
    const baseKey = {
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 89,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
    };
    const shadowTextarea = { tagName: 'TEXTAREA' };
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
    const throwingComposed = {
      ...baseKey,
      composedPath: () => {
        throw new Error('path error');
      },
    };

    // Artifacts
    expect(shouldIgnoreArtifactHotkey(baseKey, cleanDoc)).toBe(false);
    expect(shouldIgnoreArtifactHotkey({ ...baseKey, keyCode: 229 }, cleanDoc)).toBe(true);
    expect(shouldIgnoreArtifactHotkey({ ...baseKey, isComposing: true }, cleanDoc)).toBe(true);
    expect(
      shouldIgnoreArtifactHotkey({ ...baseKey, composedPath: () => [shadowTextarea] }, cleanDoc),
    ).toBe(true);
    expect(shouldIgnoreArtifactHotkey(baseKey, modalDoc)).toBe(true);
    expect(shouldIgnoreArtifactHotkey(baseKey, cleanClassThrowingDoc)).toBe(true);
    expect(shouldIgnoreArtifactHotkey(throwingComposed, cleanDoc)).toBe(false);

    // Cairns
    expect(shouldIgnoreCairnHotkey(baseKey as unknown as KeyboardEvent, cleanDoc)).toBe(false);
    expect(
      shouldIgnoreCairnHotkey({ ...baseKey, keyCode: 229 } as unknown as KeyboardEvent, cleanDoc),
    ).toBe(true);
    expect(
      shouldIgnoreCairnHotkey(baseKey as unknown as KeyboardEvent, cleanClassThrowingDoc),
    ).toBe(true);
    expect(shouldIgnoreCairnHotkey(throwingComposed as unknown as KeyboardEvent, cleanDoc)).toBe(
      false,
    );

    // Journal
    expect(shouldIgnoreJournalHotkey(baseKey, cleanDoc)).toBe(false);
    expect(shouldIgnoreJournalHotkey({ ...baseKey, keyCode: 229 }, cleanDoc)).toBe(true);
    expect(shouldIgnoreJournalHotkey(baseKey, cleanClassThrowingDoc)).toBe(true);
    expect(shouldIgnoreJournalHotkey(throwingComposed, cleanDoc)).toBe(false);

    // World markings
    expect(shouldIgnoreMarkingsHotkey(baseKey as unknown as KeyboardEvent, cleanDoc)).toBe(false);
    expect(
      shouldIgnoreMarkingsHotkey(
        { ...baseKey, keyCode: 229 } as unknown as KeyboardEvent,
        cleanDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreMarkingsHotkey(baseKey as unknown as KeyboardEvent, cleanClassThrowingDoc),
    ).toBe(true);
    expect(shouldIgnoreMarkingsHotkey(throwingComposed as unknown as KeyboardEvent, cleanDoc)).toBe(
      false,
    );
  });

  it('catches rejected store.flush() promises cleanly during stop() across artifacts, journal, and world-markings', async () => {
    const app = makeFakeApp();
    const doc = makeStubDoc();
    const win = {
      location: { origin: 'https://arcward.app', pathname: '/r/amber-reach', search: '', hash: '' },
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as Window;

    const rejectingArtifactStore: ArtifactStore = {
      backend: () => 'memory',
      load: vi.fn(async () => null),
      save: vi.fn(),
      flush: vi.fn(async () => {
        throw new Error('flush failed');
      }),
      dispose: vi.fn(),
    };
    const artifacts = attachPhysicalArtifacts(app, { doc, win, store: rejectingArtifactStore });
    artifacts.stop();

    const rejectingJournalStore: FieldJournalStore = {
      backend: 'memory',
      load: vi.fn(async () => null),
      save: vi.fn(async () => false),
      scheduleSave: vi.fn(),
      flush: vi.fn(async () => {
        throw new Error('flush failed');
      }),
      dispose: vi.fn(),
    };
    const journal = attachFieldJournal(app, { doc, win, store: rejectingJournalStore });
    journal.stop();

    const rejectingMarkingsStore: WorldMarkingStore = {
      backend: () => 'memory',
      load: vi.fn(async () => null),
      save: vi.fn(),
      flush: vi.fn(async () => {
        throw new Error('flush failed');
      }),
      dispose: vi.fn(),
    };
    const markings = attachWorldMarkings(app, { doc, win, store: rejectingMarkingsStore });
    markings.stop();

    await Promise.resolve();
    await Promise.resolve();
    expect(rejectingArtifactStore.flush).toHaveBeenCalledTimes(1);
    expect(rejectingMarkingsStore.flush).toHaveBeenCalledTimes(1);
  });
});
