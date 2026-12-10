import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { shouldIgnoreJournalHotkey } from '../journal/boot.ts';
import fieldJournalFlag, { FIELD_JOURNAL_FLAG } from './field-journal.ts';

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

describe('field-journal feature flag (#1109)', () => {
  it('registers behind ?flags=field-journal with stable metadata and stays inert without spec', () => {
    expect(fieldJournalFlag.name).toBe(FIELD_JOURNAL_FLAG);
    expect(FIELD_JOURNAL_FLAG).toBe('field-journal');
    expect(fieldJournalFlag.task).toBe('field-journal');
    expect(fieldJournalFlag.apply?.({ spec: undefined } as unknown as App)).toBeUndefined();
  });

  it('guards KeyJ against open dialogs, editable targets, modifiers, repeat, defaultPrevented, and .aw-clean', () => {
    expect(shouldIgnoreJournalHotkey(keyEv(), fakeDoc())).toBe(false);
    expect(shouldIgnoreJournalHotkey(keyEv({ defaultPrevented: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreJournalHotkey(keyEv({ repeat: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreJournalHotkey(keyEv({ ctrlKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreJournalHotkey(keyEv({ metaKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreJournalHotkey(keyEv({ altKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreJournalHotkey(keyEv({ shiftKey: true }), fakeDoc())).toBe(true);
    expect(shouldIgnoreJournalHotkey(keyEv(), fakeDoc({ dialogOpen: true }))).toBe(true);
    expect(shouldIgnoreJournalHotkey(keyEv(), fakeDoc({ cleanView: true }))).toBe(true);
    expect(
      shouldIgnoreJournalHotkey(
        keyEv({ target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget }),
        fakeDoc(),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreJournalHotkey(
        keyEv({ target: { tagName: 'TEXTAREA' } as unknown as EventTarget }),
        fakeDoc(),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreJournalHotkey(
        keyEv({ target: { tagName: 'SELECT' } as unknown as EventTarget }),
        fakeDoc(),
      ),
    ).toBe(true);
    expect(
      shouldIgnoreJournalHotkey(
        keyEv({
          target: { tagName: 'BUTTON', isContentEditable: false } as unknown as EventTarget,
        }),
        fakeDoc(),
      ),
    ).toBe(false);
  });
});
