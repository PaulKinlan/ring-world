// Scenario 5 (`discovery`) of the Complete Player Journey regression matrix (`#5992`):
// Find ruin/clue -> log journal once -> switch ring & reload -> revisit without duplicate completion.
import { fromAbsS } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { FIELD_JOURNAL_ACTION_EVENT } from '@arcward/ui';
import { heroLandmarksNear, registerAllWorldGenerators, ringContext } from '@arcward/worldgen';
import { openStartForRing } from '../integration/start-view-search.ts';
import { attachLoreDecoder } from '../lore-decoder/boot.ts';
import { LORE_CLUE_HOST_CLASS } from '../lore-decoder/clue-ui.ts';
import { createMemoryLoreStore } from '../lore-decoder/store.ts';
import { LORE_OPEN_CLUE_EVENT } from '../lore-decoder/types.ts';
import {
  assertStep,
  createTestAppHarness,
  FakeDomDocument,
  JourneyAssertionError,
} from './storage-rig.ts';
import type { JourneyResult, JourneyStepTrace } from './types.ts';

/** 5. Discovery: find ruin/clue -> log journal -> leave (ring switch/reload) -> revisit without duplicates. */
export async function runDiscoveryScenario(): Promise<JourneyResult> {
  const seed = 'amber-hollow:small';
  const t0 = performance.now();
  const steps: JourneyStepTrace[] = [];

  try {
    registerAllWorldGenerators();
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const otherSpec = ringSpecFromName('tessaly-dawn', presets.small).spec;
    const ctx = ringContext(spec);
    const startPos = openStartForRing(spec, fromAbsS(0, spec.circumferenceM, 0, 0)).pos;
    const landmarks = heroLandmarksNear(ctx, startPos, 8_000, 6);
    const firstLandmark = landmarks[0];
    assertStep(
      firstLandmark !== undefined,
      steps,
      'discovery',
      'locate-ruin-landmark',
      seed,
      'seeded hero landmark exists on amber-hollow',
      String(landmarks.length),
    );
    if (!firstLandmark) throw new Error('Expected hero landmark');

    const store = createMemoryLoreStore();
    const doc = new FakeDomDocument();
    const win = new EventTarget();
    const harness = createTestAppHarness(spec, firstLandmark.pos, [
      'first-light',
      'lore-decoder',
      'expedition-journal',
    ]);
    let journalLogCount = 0;
    doc.addEventListener(FIELD_JOURNAL_ACTION_EVENT, () => {
      journalLogCount += 1;
    });

    const ctrl = attachLoreDecoder(harness.app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      store,
      intervalMs: 0,
      getRingContext: () => ctx,
    });

    try {
      const dispatchDiscovery = (targetWin: EventTarget) =>
        targetWin.dispatchEvent(
          new CustomEvent('first-light:next', {
            detail: {
              ringName: spec.name,
              ringKey: ringKey(spec),
              pos: firstLandmark.pos,
              target: {
                kind: firstLandmark.kind,
                label: firstLandmark.kind,
                pos: firstLandmark.pos,
                source: 'hero-landmark',
              },
              discoveredName: 'Builder Landmark',
            },
          }),
        );

      dispatchDiscovery(win);
      const clue = ctrl.getJourneyClue();
      assertStep(
        clue !== null && clue.status === 'active' && clue.journalRecorded === false,
        steps,
        'discovery',
        'reveal-clue',
        seed,
        'active journey clue resolved',
        clue ? `${clue.clueId}:${clue.status}` : 'null',
      );
      if (!clue) throw new Error('Expected journey clue');

      win.dispatchEvent(new CustomEvent(LORE_OPEN_CLUE_EVENT, { detail: { clueId: clue.clueId } }));
      const card = doc.body.findAll((el) => el.className.includes(LORE_CLUE_HOST_CLASS))[0];
      const recordBtn = card?.findAll((el) => el.attrs.get('data-action') === 'record-clue')[0];
      recordBtn?.click();

      assertStep(
        ctrl.getJourneyClue()?.journalRecorded === true && journalLogCount === 1,
        steps,
        'discovery',
        'record-clue-once',
        seed,
        'journalRecorded=true and journalLogCount=1',
        `recorded=${String(ctrl.getJourneyClue()?.journalRecorded)} count=${journalLogCount}`,
      );

      // Leave amber-hollow (switch to tessaly-dawn), return, and revisit in a fresh controller over same store.
      harness.setRing(otherSpec, fromAbsS(0, otherSpec.circumferenceM, 0, 0));
      ctrl.stop();

      const docReload = new FakeDomDocument();
      const winReload = new EventTarget();
      let reloadLogCount = 0;
      docReload.addEventListener(FIELD_JOURNAL_ACTION_EVENT, () => {
        reloadLogCount += 1;
      });
      const reloadHarness = createTestAppHarness(spec, firstLandmark.pos, [
        'first-light',
        'lore-decoder',
        'expedition-journal',
      ]);
      const ctrlReload = attachLoreDecoder(reloadHarness.app, {
        doc: docReload as unknown as Document,
        win: winReload as unknown as Window,
        store,
        intervalMs: 0,
        getRingContext: () => ctx,
      });
      try {
        dispatchDiscovery(winReload);
        const reloadedClue = ctrlReload.getJourneyClue();
        assertStep(
          reloadedClue !== null &&
            reloadedClue.clueId === clue.clueId &&
            reloadedClue.journalRecorded === true &&
            reloadLogCount === 0,
          steps,
          'discovery',
          'revisit-preserves-clue-without-duplicate',
          seed,
          `same clue=${clue.clueId} journalRecorded=true reloadLogCount=0`,
          reloadedClue
            ? `clue=${reloadedClue.clueId} journalRecorded=${reloadedClue.journalRecorded} logs=${reloadLogCount}`
            : 'null',
        );
      } finally {
        ctrlReload.stop();
      }

      return {
        id: 'discovery',
        issueRef: '#5979',
        status: 'pass',
        layer: 'node',
        seed,
        durationMs: Math.round((performance.now() - t0) * 100) / 100,
        freshReaderVerified: true,
        steps,
        notes:
          'Preserved discovered Builder clue across ring switch + reload without duplicate completion.',
      };
    } finally {
      ctrl.stop();
    }
  } catch (err: unknown) {
    const failure =
      err instanceof JourneyAssertionError
        ? err.failure
        : {
            scenario: 'discovery' as const,
            lastCompletedStep: steps.at(-1)?.name ?? 'start',
            seed,
            expected: 'journey completes without exception',
            observed: err instanceof Error ? err.message : String(err),
          };
    return {
      id: 'discovery',
      issueRef: '#5979',
      status: 'fail',
      layer: 'node',
      seed,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      freshReaderVerified: false,
      steps,
      notes: failure.observed,
      failure,
    };
  }
}
