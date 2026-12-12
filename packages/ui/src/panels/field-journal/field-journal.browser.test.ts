import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import {
  FIELD_JOURNAL_ACTION_EVENT,
  FIELD_JOURNAL_EVENT,
  FIELD_JOURNAL_READY_EVENT,
  FIELD_JOURNAL_ROW_NOTE_EVENT,
  type FieldJournalActionDetail,
  type FieldJournalPanelDetail,
  type FieldJournalRowNoteDetail,
  type UiJournalEntry,
  type UiJournalSummary,
} from './types.ts';

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function sampleSummary(): UiJournalSummary {
  return {
    ringLabel: 'Amber Hollow',
    totalEntries: 2,
    pinnedCount: 1,
    visitedProvinceCount: 1,
    decodedGlyphCount: 1,
    distanceTraveledM: 1_250,
    glyphSightings: {
      water: 3,
      station: 1,
      passage: 0,
      plates: 0,
      foundation: 0,
      shelter: 0,
      danger: 0,
      star: 0,
    },
  };
}

function sampleEntries(): UiJournalEntry[] {
  return [
    {
      id: 'j-sur-2',
      seq: 2,
      kind: 'survey',
      addressLabel: '/r/amber-hollow/tavu/12,0',
      provinceId: 3,
      sectorCode: 'tavu',
      elevationM: 48,
      distanceM: 310,
      tags: ['vista', 'rim-view'],
      glyph: 'water',
      simTimeS: 20,
      pinned: true,
    },
    {
      id: 'j-pro-1',
      seq: 1,
      kind: 'province',
      addressLabel: '/r/amber-hollow/tavu/0,0',
      provinceId: 3,
      sectorCode: 'tavu',
      elevationM: 12,
      distanceM: 0,
      tags: [],
      glyph: null,
      simTimeS: 5,
      pinned: false,
    },
  ];
}

function relativeLuminance(rgb: string): number {
  const m = rgb.match(/\d+(?:\.\d+)?/g);
  if (!m || m.length < 3) return 0;
  const ch = m.slice(0, 3).map((s) => {
    const v = Number(s) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (ch[0] ?? 0) + 0.7152 * (ch[1] ?? 0) + 0.0722 * (ch[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('ui/panels/field-journal (Chromium #1109)', () => {
  it('stays dormant with zero DOM nodes until activated and emits READY handshake', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
    };
    document.addEventListener(FIELD_JOURNAL_READY_EVENT, onReady);
    cleanups.push(() => document.removeEventListener(FIELD_JOURNAL_READY_EVENT, onReady));

    const mounted = mountFake();
    cleanups.push(() => mounted.ui.destroy());

    expect(readyCount).toBe(1);
    const host = mounted.panel('field-journal');
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
  });

  it('opens an accessible zero-free-text dialog with WCAG AA contrast and dispatches actions', () => {
    const mounted = mountFake();
    cleanups.push(() => mounted.ui.destroy());
    const host = mounted.panel('field-journal');

    const actions: FieldJournalActionDetail[] = [];
    const onAction = (e: Event) => {
      actions.push((e as CustomEvent<FieldJournalActionDetail>).detail);
    };
    document.addEventListener(FIELD_JOURNAL_ACTION_EVENT, onAction);
    cleanups.push(() => document.removeEventListener(FIELD_JOURNAL_ACTION_EVENT, onAction));

    document.dispatchEvent(
      new CustomEvent<FieldJournalPanelDetail>(FIELD_JOURNAL_EVENT, {
        detail: {
          active: true,
          openDialog: true,
          entries: sampleEntries(),
          summary: sampleSummary(),
        },
      }),
    );

    expect(host.hidden).toBe(false);
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-journal-dialog');
    expect(dialog?.open).toBe(true);
    expect(dialog?.querySelectorAll('input[type="text"], textarea').length).toBe(0);

    // WCAG 2.2 AA contrast check (>= 4.5:1) on dialog text & primary CTA.
    const heading = dialog?.querySelector<HTMLElement>('.aw-journal-title');
    const primaryBtn = dialog?.querySelector<HTMLButtonElement>('button.aw-journal-primary');
    expect(heading).not.toBeNull();
    expect(primaryBtn).not.toBeNull();
    if (dialog && heading && primaryBtn) {
      const dlgBg = getComputedStyle(dialog).backgroundColor;
      const headFg = getComputedStyle(heading).color;
      expect(contrastRatio(headFg, dlgBg)).toBeGreaterThanOrEqual(4.5);

      const btnBg = getComputedStyle(primaryBtn).backgroundColor;
      const btnFg = getComputedStyle(primaryBtn).color;
      expect(contrastRatio(btnFg, btnBg)).toBeGreaterThanOrEqual(4.5);
    }

    // Filter to Pinned -> only 1 card shown.
    const pinnedFilter = [
      ...(dialog?.querySelectorAll<HTMLButtonElement>('button.aw-journal-chip') ?? []),
    ].find((b) => b.textContent === 'Pinned');
    pinnedFilter?.click();
    expect(dialog?.querySelectorAll('.aw-journal-card').length).toBe(1);

    // Select tag 'Vista', glyph 'Station', and submit observation.
    const vistaBtn = [
      ...(dialog?.querySelectorAll<HTMLButtonElement>('button.aw-journal-chip') ?? []),
    ].find((b) => b.textContent === 'Vista');
    const stationBtn = [
      ...(dialog?.querySelectorAll<HTMLButtonElement>('button.aw-journal-chip') ?? []),
    ].find((b) => b.textContent === 'Station');
    vistaBtn?.click();
    stationBtn?.click();
    primaryBtn?.click();

    expect(actions.length).toBe(1);
    expect(actions[0]).toEqual({
      action: 'log-entry',
      kind: 'survey',
      tags: ['vista'],
      glyph: 'station',
      pinned: false,
    });

    // 'lap' and 'journey' entries render cleanly with dedicated badges and filter chips (#4964, #5115).
    document.dispatchEvent(
      new CustomEvent<FieldJournalPanelDetail>(FIELD_JOURNAL_EVENT, {
        detail: {
          active: true,
          entries: [
            ...sampleEntries(),
            {
              id: 'j-lap-3',
              seq: 3,
              kind: 'lap',
              addressLabel: '/r/amber-hollow/tavu/0,0',
              provinceId: 3,
              sectorCode: 'tavu',
              elevationM: 12,
              distanceM: 20_480,
              tags: [],
              glyph: null,
              simTimeS: 600,
              pinned: true,
            },
            {
              id: 'j-jou-4',
              seq: 4,
              kind: 'journey',
              addressLabel: '/r/amber-hollow/basne-gen/0,0',
              provinceId: 4,
              sectorCode: 'basne-gen',
              elevationM: 14,
              distanceM: 0,
              tags: [],
              glyph: null,
              simTimeS: 720,
              pinned: true,
            },
          ],
          summary: sampleSummary(),
        },
      }),
    );
    const lapsFilter = [
      ...(dialog?.querySelectorAll<HTMLButtonElement>('button.aw-journal-chip') ?? []),
    ].find((b) => b.textContent === 'Laps');
    expect(lapsFilter).toBeDefined();
    lapsFilter?.click();
    const lapCards = dialog?.querySelectorAll('.aw-journal-card') ?? [];
    expect(lapCards.length).toBe(1);
    expect(lapCards[0]?.querySelector('.aw-journal-badge')?.textContent).toBe('Lap · Pinned');

    const journeysFilter = [
      ...(dialog?.querySelectorAll<HTMLButtonElement>('button.aw-journal-chip') ?? []),
    ].find((b) => b.textContent === 'Journeys');
    expect(journeysFilter).toBeDefined();
    journeysFilter?.click();
    const journeyCards = dialog?.querySelectorAll('.aw-journal-card') ?? [];
    expect(journeyCards.length).toBe(1);
    expect(journeyCards[0]?.querySelector('.aw-journal-badge')?.textContent).toBe(
      'Journey · Pinned',
    );

    // Deactivating closes dialog and hides panel.
    document.dispatchEvent(
      new CustomEvent<FieldJournalPanelDetail>(FIELD_JOURNAL_EVENT, {
        detail: { active: false },
      }),
    );
    expect(dialog?.open).toBe(false);
    expect(host.hidden).toBe(true);
  });

  it('requests row notes only while dialog is open and renders sanitized .aw-journal-note prose (#5061)', () => {
    const mounted = mountFake();
    cleanups.push(() => mounted.ui.destroy());
    const host = mounted.panel('field-journal');

    let noteRequests = 0;
    const onRowNote = (ev: Event): void => {
      noteRequests++;
      const d = (ev as CustomEvent<FieldJournalRowNoteDetail>).detail;
      if (d.entry.id === 'p-bad') {
        (d as unknown as { text: unknown }).text = '\u0000   ';
        return;
      }
      if (d.entry.kind === 'postcard') {
        d.text = 'A quiet ridge under broken cloud.\u0000';
      }
    };
    document.addEventListener(FIELD_JOURNAL_ROW_NOTE_EVENT, onRowNote);
    cleanups.push(() => document.removeEventListener(FIELD_JOURNAL_ROW_NOTE_EVENT, onRowNote));

    const photoEntry: UiJournalEntry = {
      id: 'p-1',
      seq: 1,
      kind: 'postcard',
      addressLabel: '/r/amber-hollow/tavu/12,0',
      provinceId: 1,
      sectorCode: 'tavu',
      elevationM: 22,
      distanceM: 0,
      tags: [],
      glyph: null,
      simTimeS: 300,
      pinned: false,
    };
    const badEntry: UiJournalEntry = {
      ...photoEntry,
      id: 'p-bad',
      seq: 2,
    };
    const inlineEntry: UiJournalEntry = {
      ...photoEntry,
      id: 'p-inline',
      seq: 3,
      note: 'Inline postcard line.',
    };

    // Closed dialog performs zero row-note lookups.
    document.dispatchEvent(
      new CustomEvent<FieldJournalPanelDetail>(FIELD_JOURNAL_EVENT, {
        detail: {
          active: true,
          entries: [photoEntry, badEntry, inlineEntry],
          summary: sampleSummary(),
        },
      }),
    );
    expect(noteRequests).toBe(0);

    // Opening the dialog resolves and renders sanitized row notes without re-querying inline notes.
    document.dispatchEvent(
      new CustomEvent<FieldJournalPanelDetail>(FIELD_JOURNAL_EVENT, {
        detail: {
          active: true,
          openDialog: true,
          entries: [photoEntry, badEntry, inlineEntry],
          summary: sampleSummary(),
        },
      }),
    );
    expect(noteRequests).toBe(2);
    const notes = [...host.querySelectorAll('.aw-journal-note')].map((n) => n.textContent);
    expect(notes).toEqual(['A quiet ridge under broken cloud.', 'Inline postcard line.']);
    expect(host.querySelectorAll('.aw-journal-card').length).toBe(3);
  });

  it('meets < 0.10 ms idle panel update budget via measureBudget', async () => {
    const mounted = mountFake();
    cleanups.push(() => mounted.ui.destroy());

    const N = 200;
    const m = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        mounted.ui.update({ dayFraction: (i % 100) / 100 });
        mounted.ui.flush();
      }
    });
    const perUpdateMs = m.normalisedMs / N;
    console.log(
      `[field-journal/ui] idleUpdate=${perUpdateMs.toFixed(5)} ms (factor=${m.runnerFactor.toFixed(2)}, budget 0.100 ms)`,
    );
    // Real budget < 0.10 ms (10x CI guard per AGENTS.md rule 9).
    expect(perUpdateMs).toBeLessThan(1.0);
  });

  it('releases pointer lock and held game input when opening the modal journal dialog (#1510)', () => {
    let exits = 0;
    let releases = 0;
    const mounted = mountFake({
      exitPointerLock: () => {
        exits++;
      },
      releaseGameInput: () => {
        releases++;
      },
    });
    cleanups.push(() => mounted.ui.destroy());

    document.dispatchEvent(
      new CustomEvent<FieldJournalPanelDetail>(FIELD_JOURNAL_EVENT, {
        detail: {
          active: true,
          openDialog: true,
          summary: sampleSummary(),
          entries: sampleEntries(),
        },
      }),
    );
    expect(exits).toBe(1);
    expect(releases).toBe(1);
  });
});
