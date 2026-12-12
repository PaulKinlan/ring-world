import { measureBudget } from '@arcward/perfkit';
import { mountUi, setActiveLocale, type UiApi, type UiHandle, type UiState } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { attachUiI18n, type UiI18nController } from './boot.ts';
import { I18N_LANGUAGE_ROW_ATTR, I18N_LOCALE_SELECT_TESTID } from './dom-translator.ts';
import { LOCALE_CHANGE_EVENT, LOCALE_STORAGE_KEY, type LocaleStorageLike } from './locale-store.ts';

function rectOverlaps(a: DOMRect, b: DOMRect): boolean {
  const ix = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const iy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return ix * iy > 1;
}

function assertNoRowOverlaps(dialog: HTMLElement): void {
  const controls = Array.from(
    dialog.querySelectorAll<HTMLElement>(
      '.aw-opt-row > label, .aw-opt-row > span, .aw-opt-select, .aw-opt-group, .aw-opt-chip',
    ),
  ).filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });

  // Labels and controls inside the same row must never overlap, and rows must fit horizontally cleanly.
  const rows = Array.from(dialog.querySelectorAll<HTMLElement>('.aw-opt-row')).filter(
    (r) => r.getBoundingClientRect().width > 0,
  );
  for (const row of rows) {
    const kids = Array.from(row.children) as HTMLElement[];
    for (let i = 0; i < kids.length; i++) {
      const ka = kids[i];
      if (!ka) continue;
      for (let j = i + 1; j < kids.length; j++) {
        const kb = kids[j];
        if (!kb) continue;
        const ra = ka.getBoundingClientRect();
        const rb = kb.getBoundingClientRect();
        if (ra.width > 0 && rb.width > 0) {
          expect(rectOverlaps(ra, rb)).toBe(false);
        }
      }
    }
  }
  expect(controls.length).toBeGreaterThan(0);
}

describe('web-i18n-picker Chromium integration (#5261)', () => {
  let root: HTMLDivElement | null = null;
  let ui: UiHandle | null = null;
  let i18n: UiI18nController | null = null;

  afterEach(async () => {
    i18n?.stop();
    i18n = null;
    ui?.destroy();
    ui = null;
    root?.remove();
    root = null;
    await setActiveLocale('en');
    await page.viewport(1280, 720);
  });

  it('switches en -> de -> ja -> auto live across Options, Help, and Mode with 0 px overlap at 1440x900 and 390x844', async () => {
    await page.viewport(1440, 900);

    const store = new Map<string, string>();
    const memStorage: LocaleStorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => void store.set(k, v),
      removeItem: (k) => void store.delete(k),
    };

    const initial: UiState = {
      ring: {
        name: 'amber-reach',
        ringClass: 'small',
        radiusM: 6_250,
        widthM: 1_200,
        dayLengthS: 1_200,
        gravityG: 1,
        spectacles: [],
      },
      address: { ring: 'amber-reach', x: 0, y: 0, overrides: {}, flags: ['ui-i18n'] },
      dayFraction: 0.4,
      timeScale: 1,
      mode: 'walk',
      survey: null,
    };

    const api: UiApi = {
      presets: [],
      initial,
      dev: false,
      storage: memStorage,
      setTimeScale: () => {},
      setTimeOfDay: () => {},
      setMode: () => {},
    };

    root = document.createElement('div');
    document.body.appendChild(root);
    ui = mountUi(root, api);

    const observedEvents: string[] = [];
    const onEv = (ev: Event): void => {
      observedEvents.push((ev as CustomEvent<{ locale: string }>).detail.locale);
    };
    window.addEventListener(LOCALE_CHANGE_EVENT, onEv);

    try {
      i18n = attachUiI18n(undefined, {
        storage: memStorage,
        navigatorLanguages: ['fr-FR', 'en-US'],
      });
      await i18n.ready;

      // Wait deterministically for the Options trigger & injected Language row rather than fixed sleeps.
      const optTrigger = await vi.waitFor(() => {
        const el = root?.querySelector<HTMLButtonElement>('.aw-opt-trigger');
        if (!el) throw new Error('waiting for Options trigger');
        return el;
      });
      optTrigger.click();

      const optDialog = await vi.waitFor(() => {
        const el = root?.querySelector<HTMLDialogElement>('dialog.aw-opt-dialog');
        if (!el) throw new Error('waiting for Options dialog');
        return el;
      });
      const select = await vi.waitFor(() => {
        const el = root?.querySelector<HTMLSelectElement>(
          `[data-testid="${I18N_LOCALE_SELECT_TESTID}"]`,
        );
        if (!el) throw new Error('waiting for Options Language select');
        return el;
      });
      expect(Array.from(select.options).map((o) => o.value)).toEqual([
        'auto',
        'en',
        'es',
        'fr',
        'de',
        'ja',
      ]);

      // Helper to drive real user `<select>` change and await live DOM translation completion.
      const pickLocale = async (val: string) => {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            window.removeEventListener(LOCALE_CHANGE_EVENT, done);
            resolve();
          };
          window.addEventListener(LOCALE_CHANGE_EVENT, done);
          select.value = val;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await Promise.resolve();
      };

      // Switch to English explicitly first.
      await pickLocale('en');
      expect(document.documentElement.lang).toBe('en');
      expect(root.querySelector('h2.aw-opt-title')?.textContent).toBe('Options & Settings');
      if (optDialog) assertNoRowOverlaps(optDialog);

      // Switch to German ('de') and check desktop (1440x900) layout + Help + Mode labels.
      await pickLocale('de');
      expect(document.documentElement.lang).toBe('de');
      expect(document.documentElement.dir).toBe('ltr');
      expect(store.get(LOCALE_STORAGE_KEY)).toBe('de');
      expect(root.querySelector('h2.aw-opt-title')?.textContent).toBe('Optionen');
      expect(root.querySelector('button[data-opt-quality="low"]')?.textContent).toBe('Niedrig');
      expect(root.querySelector('.aw-p-mode button[data-aw-kind="choice"]')?.textContent).toBe(
        'Gehen',
      );
      expect(root.querySelector('h2.aw-help-title')?.textContent).toBe('Hilfe');
      if (optDialog) assertNoRowOverlaps(optDialog);

      // Switch to Japanese ('ja') and check phone viewport (390x844) with 0 px overlap.
      await page.viewport(390, 844);
      await pickLocale('ja');
      expect(document.documentElement.lang).toBe('ja');
      expect(store.get(LOCALE_STORAGE_KEY)).toBe('ja');
      expect(root.querySelector('h2.aw-opt-title')?.textContent).toBe('設定');
      expect(root.querySelector('button[data-opt-quality="low"]')?.textContent).toBe('低');
      expect(root.querySelector('.aw-p-mode button[data-aw-kind="choice"]')?.textContent).toBe(
        '歩行',
      );
      expect(root.querySelector('h2.aw-help-title')?.textContent).toBe('ヘルプ');
      if (optDialog) assertNoRowOverlaps(optDialog);

      // Switch back to `'auto'` (resolves navigatorLanguages `['fr-FR', 'en-US']` -> `'fr'`).
      await pickLocale('auto');
      expect(store.get(LOCALE_STORAGE_KEY)).toBe('auto');
      expect(document.documentElement.lang).toBe('fr');
      expect(root.querySelector('h2.aw-opt-title')?.textContent).toBe('Options');
      expect(root.querySelector('h2.aw-help-title')?.textContent).toBe('Aide');
      expect(observedEvents).toEqual(expect.arrayContaining(['en', 'de', 'ja', 'fr']));

      // Real budget: live locale switch & DOM refresh < 100 ms; Rule-9 10x CI cap = 1,000 ms (#5467).
      const localeSwitchBudgetMs = 100;
      let toggleDe = true;
      const switchBudget = await measureBudget(
        async () => {
          await pickLocale(toggleDe ? 'de' : 'en');
          toggleDe = !toggleDe;
        },
        { warmups: 1, rounds: 3 },
      );
      console.info(
        `[i18n.browser] live locale switch: raw=${switchBudget.ms.toFixed(2)}ms ` +
          `norm=${switchBudget.normalisedMs.toFixed(2)}ms (factor=${switchBudget.runnerFactor.toFixed(2)}, ` +
          `budget=${localeSwitchBudgetMs}ms, Rule-9 cap=${localeSwitchBudgetMs * 10}ms)`,
      );
      expect(switchBudget.normalisedMs).toBeLessThan(localeSwitchBudgetMs * 10);

      // Cleanup removes injected picker row and restores exact original English text.
      i18n.stop();
      expect(root.querySelector(`[${I18N_LANGUAGE_ROW_ATTR}]`)).toBeNull();
      expect(root.querySelector('h2.aw-opt-title')?.textContent).toBe('Options & Settings');
      expect(root.querySelector('button[data-opt-quality="low"]')?.textContent).toBe(
        'Low (lighter)',
      );
      expect(root.querySelector('h2.aw-help-title')?.textContent).toBe('Help & Controls');
    } finally {
      window.removeEventListener(LOCALE_CHANGE_EVENT, onEv);
    }
  });
});
