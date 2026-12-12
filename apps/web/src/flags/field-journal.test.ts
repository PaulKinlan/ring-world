import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import * as journalBoot from '../journal/boot.ts';
import fieldJournalFlag, { FIELD_JOURNAL_FLAG } from './field-journal.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    expect(journalBoot.shouldIgnoreJournalHotkey(keyEv(), fakeDoc())).toBe(false);
    expect(
      journalBoot.shouldIgnoreJournalHotkey(keyEv({ defaultPrevented: true }), fakeDoc()),
    ).toBe(true);
    expect(journalBoot.shouldIgnoreJournalHotkey(keyEv({ repeat: true }), fakeDoc())).toBe(true);
    expect(journalBoot.shouldIgnoreJournalHotkey(keyEv({ ctrlKey: true }), fakeDoc())).toBe(true);
    expect(journalBoot.shouldIgnoreJournalHotkey(keyEv({ metaKey: true }), fakeDoc())).toBe(true);
    expect(journalBoot.shouldIgnoreJournalHotkey(keyEv({ altKey: true }), fakeDoc())).toBe(true);
    expect(journalBoot.shouldIgnoreJournalHotkey(keyEv({ shiftKey: true }), fakeDoc())).toBe(true);
    expect(journalBoot.shouldIgnoreJournalHotkey(keyEv(), fakeDoc({ dialogOpen: true }))).toBe(
      true,
    );
    expect(journalBoot.shouldIgnoreJournalHotkey(keyEv(), fakeDoc({ cleanView: true }))).toBe(true);
    expect(
      journalBoot.shouldIgnoreJournalHotkey(
        keyEv({ target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget }),
        fakeDoc(),
      ),
    ).toBe(true);
    expect(
      journalBoot.shouldIgnoreJournalHotkey(
        keyEv({ target: { tagName: 'TEXTAREA' } as unknown as EventTarget }),
        fakeDoc(),
      ),
    ).toBe(true);
    expect(
      journalBoot.shouldIgnoreJournalHotkey(
        keyEv({ target: { tagName: 'SELECT' } as unknown as EventTarget }),
        fakeDoc(),
      ),
    ).toBe(true);
    expect(
      journalBoot.shouldIgnoreJournalHotkey(
        keyEv({
          target: { tagName: 'BUTTON', isContentEditable: false } as unknown as EventTarget,
        }),
        fakeDoc(),
      ),
    ).toBe(false);
  });

  it('defers journal/boot attach at idle cold boot while signaling active UI pill, and activates on KeyJ (#4765)', async () => {
    const docBus = new EventTarget();
    const winBus = new EventTarget();
    const dispatched: Array<{ active?: boolean; openDialog?: boolean }> = [];
    docBus.addEventListener('arcward:field-journal', (ev) => {
      dispatched.push((ev as CustomEvent<{ active?: boolean; openDialog?: boolean }>).detail);
    });
    vi.stubGlobal('document', docBus);
    vi.stubGlobal('window', winBus);

    const attachSpy = vi
      .spyOn(journalBoot, 'attachFieldJournal')
      .mockReturnValue({ stop: vi.fn() });

    const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const stop = fieldJournalFlag.apply?.({
      spec,
      sim: { on: () => () => {}, send: vi.fn() },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    expect(typeof stop).toBe('function');

    await vi.dynamicImportSettled();
    expect(attachSpy).not.toHaveBeenCalled();
    expect(dispatched).toEqual([{ active: true, showTrigger: false }]);

    docBus.dispatchEvent(new CustomEvent('arcward:field-journal-ready'));
    expect(dispatched).toEqual([
      { active: true, showTrigger: false },
      { active: true, showTrigger: false },
    ]);

    winBus.dispatchEvent(
      new CustomEvent('keydown') as unknown as KeyboardEvent, // ignored wrong code
    );
    expect(attachSpy).not.toHaveBeenCalled();

    const keyEvObj = Object.assign(new Event('keydown', { cancelable: true }), {
      code: 'KeyJ',
      repeat: false,
    });
    winBus.dispatchEvent(keyEvObj);
    await vi.dynamicImportSettled();
    expect(keyEvObj.defaultPrevented).toBe(true);
    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(attachSpy).toHaveBeenCalledWith(expect.anything(), { showTrigger: false });
    expect(dispatched.at(-1)).toEqual({ active: true, showTrigger: false, openDialog: true });

    stop?.();

    // arcward:open-field-journal upgrades & signals openDialog on bare `/`.
    attachSpy.mockClear();
    dispatched.length = 0;
    const stopOpen = fieldJournalFlag.apply?.({
      spec,
      sim: { on: () => () => {}, send: vi.fn() },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    await vi.dynamicImportSettled();
    const openEv = new CustomEvent('arcward:open-field-journal', { cancelable: true });
    expect(docBus.dispatchEvent(openEv)).toBe(false);
    await vi.dynamicImportSettled();
    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(attachSpy).toHaveBeenCalledWith(expect.anything(), { showTrigger: false });
    expect(dispatched.at(-1)).toEqual({ active: true, showTrigger: false, openDialog: true });
    stopOpen?.();

    // Explicit ?flags=field-journal passes showTrigger: true.
    attachSpy.mockClear();
    const stopExplicit = fieldJournalFlag.apply?.({
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [FIELD_JOURNAL_FLAG] },
      sim: { on: () => () => {}, send: vi.fn() },
      readLiveView: () => null,
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as App);
    await vi.dynamicImportSettled();
    expect(attachSpy).toHaveBeenCalledTimes(1);
    expect(attachSpy).toHaveBeenCalledWith(expect.anything(), { showTrigger: true });
    stopExplicit?.();
  });
});
