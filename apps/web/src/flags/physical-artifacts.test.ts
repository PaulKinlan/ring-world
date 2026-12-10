import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { shouldIgnoreArtifactHotkey } from '../artifacts/boot.ts';
import physicalArtifactsFlag, { PHYSICAL_ARTIFACTS_FLAG } from './physical-artifacts.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeDoc(opts: { dialogOpen?: boolean; cleanView?: boolean } = {}) {
  return {
    querySelector(sel: string) {
      if (sel === 'dialog[open]') return opts.dialogOpen ? ({} as Element) : null;
      if (sel === '.aw-ui.aw-clean') return opts.cleanView ? ({} as Element) : null;
      return null;
    },
  };
}

function keyEv(over: Partial<KeyboardEvent> = {}) {
  return {
    defaultPrevented: false,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    ...over,
  };
}

describe('physical-artifacts feature flag (#194)', () => {
  it('registers behind ?flags=physical-artifacts with stable metadata', () => {
    expect(physicalArtifactsFlag.name).toBe(PHYSICAL_ARTIFACTS_FLAG);
    expect(PHYSICAL_ARTIFACTS_FLAG).toBe('physical-artifacts');
    expect(physicalArtifactsFlag.task).toBe('physical-artifacts');
  });

  it('guards KeyY against open dialogs, editable targets, modifiers, repeat, defaultPrevented, and .aw-clean', () => {
    expect(shouldIgnoreArtifactHotkey(keyEv(), fakeDoc())).toBe(false);
    expect(shouldIgnoreArtifactHotkey(keyEv({ defaultPrevented: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreArtifactHotkey(keyEv({ repeat: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreArtifactHotkey(keyEv({ ctrlKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreArtifactHotkey(keyEv({ metaKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreArtifactHotkey(keyEv({ altKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreArtifactHotkey(keyEv({ shiftKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreArtifactHotkey(keyEv(), fakeDoc({ dialogOpen: true }))).toBe(true);
    expect(shouldIgnoreArtifactHotkey(keyEv(), fakeDoc({ cleanView: true }))).toBe(true);
    expect(
      shouldIgnoreArtifactHotkey(
        keyEv({ target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget }),
        fakeDoc(),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreArtifactHotkey(
        keyEv({ target: { tagName: 'SELECT' } as unknown as EventTarget }),
        fakeDoc(),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreArtifactHotkey(
        keyEv({
          target: { tagName: 'BUTTON', isContentEditable: false } as unknown as EventTarget,
        }),
        fakeDoc(),
      ),
    ).toBe(false);
  });

  it('captures ?artifact= during configure(opts) before replaceState clears location.search', () => {
    expect(typeof physicalArtifactsFlag.configure).toBe('function');
    physicalArtifactsFlag.configure?.({
      location: { search: '?flags=physical-artifacts&artifact=chime.lydian.glass' } as Location,
    } as never);
    expect(physicalArtifactsFlag.apply?.({ spec: undefined } as unknown as App)).toBeUndefined();
  });
});
