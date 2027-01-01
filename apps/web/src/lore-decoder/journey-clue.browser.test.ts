// Real Chromium bounding-box & CSSOM checks for connected Builder clue cards (`#5979`):
// - Zero bounding-box overlap between `.aw-lore-clue` and `.aw-lore-whisper:not([hidden])`
// - Responsive clamping across mobile (390x844) & desktop (1440x900) without horizontal overflow
// - Clean View `.aw-clean` hiding, Escape dismissal, CSSOM forced-colors / reduced-motion / 44px rules
// - Live DOM CustomEvent bridge between `tool-dock` clue prompt/row and `lore-decoder` clue UI
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { heroLandmarksNear, ringContext } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachDiscoveryGoals } from '../tool-dock/discovery-goals.ts';
import { attachLoreDecoder, LORE_WHISPER_EVENT } from './boot.ts';
import {
  createLoreWhisperPill,
  LORE_CLUE_HOST_CLASS,
  LORE_CLUE_STYLE_ID,
  mountLoreClueUi,
} from './clue-ui.ts';
import { createMemoryLoreStore } from './store.ts';
import {
  LORE_JOURNEY_CLUE_EVENT,
  LORE_OPEN_CLUE_EVENT,
  type LoreJourneyClueSummary,
} from './types.ts';

function makeBrowserApp() {
  const spec = ringSpecFromName('amber-hollow').spec;
  const key = ringKey(spec);
  return {
    key,
    app: {
      spec,
      address: {
        ring: 'amber-hollow',
        sector: '0+0',
        x: 0,
        y: 0,
        t: 0.38,
        look: [0, 0] as const,
        overrides: {},
        flags: ['first-light', 'lore-decoder', 'vista-hunts'],
      },
      flags: ['first-light', 'lore-decoder', 'vista-hunts'],
      onRingChange: () => () => {},
    } as unknown as App,
  };
}

describe('lore-decoder connected discovery journey UI (Chromium, #5979)', () => {
  afterEach(() => {
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
    document.querySelectorAll('.aw-fl-next, .aw-lore-clue, .aw-lore-whisper').forEach((el) => {
      el.remove();
    });
  });

  it('whispers on approach before the worker returns the next clue', async () => {
    const spec = ringSpecFromName('verdant-halo').spec;
    const ctx = ringContext(spec);
    const hero = heroLandmarksNear(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, 8000, 16)[0];
    if (!hero) throw new Error('Expected a Builder site');
    let pos = hero.pos;
    const app = {
      ...makeBrowserApp().app,
      spec,
      flags: ['lore-decoder', 'lore-expedition'],
      readLiveView: () => ({ pos, tick: 1, look: [0, 0] }),
      readCurrentView: () => ({ pos, look: [0, 0], mode: 'walk', timeS: 0 }),
    } as unknown as App;
    const whisper = vi.fn();
    document.addEventListener(LORE_WHISPER_EVENT, whisper);
    const ctrl = attachLoreDecoder(app, {
      intervalMs: 0,
      store: createMemoryLoreStore(),
      getRingContext: () => ctx,
    });
    const posts = vi.spyOn(Worker.prototype, 'postMessage');
    try {
      pos = { ...pos, s: pos.s + 12 };
      const elapsed = await measureBudget(() => ctrl.refreshNow(false), { rounds: 1, warmups: 0 });
      console.log(`Inscription approach: ${elapsed.ms} ms`);
      // 50 ms long-task budget; wall-clock cap at 10x.
      expect(elapsed.normalisedMs).toBeLessThan(500);
      expect(whisper).toHaveBeenCalledOnce();
      expect(ctrl.getJourneyClue()).toBeNull();
      const worker = posts.mock.contexts.at(-1) as Worker;
      const response = await new Promise<MessageEvent>((resolve, reject) => {
        worker.addEventListener('message', resolve, { once: true });
        worker.addEventListener('error', reject, { once: true });
      });
      expect(response.data.expedition).toBeDefined();
      expect(response.data.clue.targetSiteId).toBe(ctrl.getJourneyClue()?.targetSiteId);
      expect(ctrl.getJourneyClue()?.status).toBe('active');
    } finally {
      posts.mockRestore();
      ctrl.stop();
      document.removeEventListener(LORE_WHISPER_EVENT, whisper);
    }
  });

  it('maintains 0 px overlap above visible .aw-lore-whisper, fits 390x844 & 1440x900, and obeys CSSOM guards', async () => {
    const sampleClue: LoreJourneyClueSummary = {
      clueId: 'clue:browser:1',
      ringKey: 'rk-browser',
      anchorSiteId: 'anchor:0',
      targetSiteId: 'site:2',
      targetKind: 'vault',
      targetLabel: 'Builder vault',
      targetPos: { ts0: 0, s: 700, u: 25, h: 12 },
      anchorPos: { ts0: 0, s: 120, u: 0, h: 10 },
      bearing: 'spinward',
      distanceM: 580,
      clueText: 'Inscription points to a Builder vault ~580 m spinward, higher up the ridge.',
      historyFact: 'Upper conduits sealed after solar flare.',
      returnHref: '/r/amber-hollow?sector=0+0',
      status: 'active',
      journalRecorded: false,
    };

    const whisper = createLoreWhisperPill(document, 6_000);
    let dismissedCount = 0;
    const clueUi = mountLoreClueUi(document, {
      onNoteInJournal: () => {},
      onOpenJournal: () => {},
      onSetWaypoint: () => {},
      onOpenDecoder: () => {},
      onDismiss: () => {
        dismissedCount += 1;
        clueUi.hide();
      },
    });

    try {
      for (const [vw, vh] of [
        [390, 844],
        [1440, 900],
      ] as const) {
        await page.viewport(vw, vh);
        whisper.show('Water · Spinward · Shift+L');
        clueUi.render(sampleClue, true);

        const card = document.querySelector<HTMLElement>(`.${LORE_CLUE_HOST_CLASS}`);
        const pill = document.querySelector<HTMLElement>('.aw-lore-whisper');
        expect(card).not.toBeNull();
        expect(pill).not.toBeNull();

        const cardRect = (card as HTMLElement).getBoundingClientRect();
        const pillRect = (pill as HTMLElement).getBoundingClientRect();
        expect(cardRect.left).toBeGreaterThanOrEqual(0);
        expect(cardRect.right).toBeLessThanOrEqual(vw);
        expect(cardRect.width).toBeLessThanOrEqual(560);
        expect(cardRect.top).toBeGreaterThanOrEqual(0);
        expect(cardRect.bottom).toBeLessThanOrEqual(pillRect.top);
        expect(getComputedStyle(card as HTMLElement).zIndex).toBe('50');
        if (vw === 390) {
          const clueClose = card?.querySelector<HTMLElement>('.aw-lore-clue-close');
          const clueBtn = card?.querySelector<HTMLElement>('.aw-lore-clue-btn');
          expect(clueClose?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
          expect(clueClose?.getBoundingClientRect().width).toBeGreaterThanOrEqual(43.5);
          expect(clueBtn?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
        }
      }

      // Clean View hides both elements without !important.
      const card = document.querySelector<HTMLElement>(`.${LORE_CLUE_HOST_CLASS}`) as HTMLElement;
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(card).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');

      // Escape dismisses cleanly.
      card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(dismissedCount).toBe(1);
      expect(clueUi.visible).toBe(false);

      // CSSOM rules cover forced-colors, reduced-motion, and 44px coarse pointer targets.
      const styleEl = document.getElementById(LORE_CLUE_STYLE_ID) as HTMLStyleElement | null;
      const rules = Array.from(styleEl?.sheet?.cssRules ?? []);
      expect(
        rules.some((r) => r instanceof CSSMediaRule && r.conditionText.includes('forced-colors')),
      ).toBe(true);
      expect(
        rules.some(
          (r) => r instanceof CSSMediaRule && r.conditionText.includes('prefers-reduced-motion'),
        ),
      ).toBe(true);
      expect(
        rules.some((r) => r instanceof CSSMediaRule && r.conditionText.includes('pointer: coarse')),
      ).toBe(true);
    } finally {
      whisper.remove();
      clueUi.remove();
    }
  });

  it('connects Discovery prompt Open clue button -> LORE_OPEN_CLUE_EVENT in real browser DOM', async () => {
    await page.viewport(1280, 800);
    const { app, key } = makeBrowserApp();
    let reopened = 0;
    const onOpen = () => {
      reopened += 1;
    };
    window.addEventListener(LORE_OPEN_CLUE_EVENT, onOpen);
    const goals = attachDiscoveryGoals({
      app,
      hasActiveFlag: (f) => f === 'lore-decoder' || f === 'vista-hunts',
      promptTimeoutMs: 0,
    });

    try {
      window.dispatchEvent(
        new CustomEvent(LORE_JOURNEY_CLUE_EVENT, {
          detail: {
            active: true,
            phase: 'offered',
            ringKey: key,
            clue: {
              clueId: 'c-dom',
              ringKey: key,
              anchorSiteId: 'a1',
              targetSiteId: 't2',
              targetKind: 'vault',
              targetLabel: 'Builder vault',
              targetPos: { ts0: 0, s: 500, u: 0, h: 10 },
              anchorPos: { ts0: 0, s: 100, u: 0, h: 10 },
              bearing: 'spinward',
              distanceM: 400,
              clueText: 'Clue',
              historyFact: '',
              returnHref: '/r/amber-hollow',
              status: 'active',
              journalRecorded: false,
            },
          },
        }),
      );
      window.dispatchEvent(new CustomEvent('first-light:next', { detail: { ringKey: key } }));

      await page.viewport(390, 844);
      const pill = document.querySelector<HTMLElement>('.aw-fl-next');
      expect(pill).not.toBeNull();
      expect(pill ? getComputedStyle(pill).zIndex : '').toBe('50');
      expect(pill?.textContent).toContain('Clue in mind: Builder vault (~400 m spinward)');
      const openBtn = pill?.querySelector<HTMLButtonElement>('button.aw-fl-next-btn');
      const closeBtn = pill?.querySelector<HTMLButtonElement>('button.aw-fl-next-close');
      expect(openBtn?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
      expect(closeBtn?.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5);
      expect(closeBtn?.getBoundingClientRect().width).toBeGreaterThanOrEqual(43.5);
      openBtn?.click();
      expect(reopened).toBe(1);
      expect(document.querySelector('.aw-fl-next')).toBeNull();
    } finally {
      await page.viewport(1440, 900);
      window.removeEventListener(LORE_OPEN_CLUE_EVENT, onOpen);
      goals.stop();
    }
  });
});
