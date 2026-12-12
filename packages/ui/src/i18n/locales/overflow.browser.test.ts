// Chromium layout overflow & sibling-overlap check for expanded German & 1.35x pseudo-locale
// HUD strings on `.aw-top-right` and `.aw-sheet` (docs/tasks/ui-i18n-locales.md, #5249).
import { afterEach, describe, expect, it } from 'vitest';
import type { MessageCatalog, MessageKey } from '../types.ts';
import { DE_MESSAGES } from './de.ts';
import { buildPseudoLocaleCatalog } from './pseudo.ts';

const HUD_PILL_KEYS: readonly MessageKey[] = [
  'hud.walk',
  'hud.fly',
  'hud.tools',
  'hud.options',
  'hud.help',
  'hud.share',
];

const SHEET_ROW_KEYS: readonly MessageKey[] = [
  'options.title',
  'options.language',
  'options.languageAuto',
  'options.audioMute',
  'options.audioVolume',
  'options.reducedMotion',
  'options.highContrast',
  'hud.close',
];

let hostEl: HTMLElement | null = null;
let styleEl: HTMLStyleElement | null = null;

afterEach(() => {
  hostEl?.remove();
  hostEl = null;
  styleEl?.remove();
  styleEl = null;
});

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return (
    a.left < b.right - 0.5 &&
    b.left < a.right - 0.5 &&
    a.top < b.bottom - 0.5 &&
    b.top < a.bottom - 0.5
  );
}

function mountLayoutFixture(
  catalog: MessageCatalog,
  viewportWidth: number,
): {
  topRight: HTMLElement;
  sheet: HTMLElement;
} {
  styleEl = document.createElement('style');
  styleEl.textContent = [
    '.aw-i18n-stage { position: fixed; inset: 0; overflow: hidden; box-sizing: border-box; font: 13px/1.35 system-ui, sans-serif; }',
    '.aw-i18n-stage .aw-top-right { position: absolute; inset-block-start: 12px; inset-inline-end: 12px; max-inline-size: calc(100% - 24px); display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; box-sizing: border-box; }',
    '.aw-i18n-stage .aw-pill { padding-block: 6px; padding-inline: 10px; border-radius: 999px; border: 1px solid #667; background: #141a24; color: #eef2f7; max-inline-size: 100%; overflow-wrap: anywhere; white-space: nowrap; }',
    '.aw-i18n-stage .aw-sheet { position: absolute; inset-block-end: 12px; inset-inline: 12px; max-inline-size: min(420px, calc(100% - 24px)); margin-inline: auto; padding-block: 12px; padding-inline: 14px; border-radius: 14px; border: 1px solid #667; background: #101620; color: #eef2f7; display: flex; flex-direction: column; gap: 8px; box-sizing: border-box; }',
    '.aw-i18n-stage .aw-sheet-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-inline-size: 0; }',
    '.aw-i18n-stage .aw-sheet-label { min-inline-size: 0; overflow-wrap: anywhere; text-align: start; }',
  ].join('\n');
  document.head.appendChild(styleEl);

  const stage = document.createElement('div');
  stage.className = 'aw-i18n-stage';
  stage.style.width = `${viewportWidth}px`;
  stage.style.height = viewportWidth < 600 ? '844px' : '900px';

  const topRight = document.createElement('div');
  topRight.className = 'aw-top-right';
  for (const key of HUD_PILL_KEYS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-pill';
    btn.textContent = catalog[key];
    topRight.appendChild(btn);
  }

  const sheet = document.createElement('section');
  sheet.className = 'aw-sheet';
  for (const key of SHEET_ROW_KEYS) {
    const row = document.createElement('div');
    row.className = 'aw-sheet-row';
    const label = document.createElement('span');
    label.className = 'aw-sheet-label';
    label.textContent = catalog[key];
    row.appendChild(label);
    sheet.appendChild(row);
  }

  stage.appendChild(topRight);
  stage.appendChild(sheet);
  document.body.appendChild(stage);
  hostEl = stage;
  return { topRight, sheet };
}

describe('i18n locale layout overflow checks (Chromium, #5249)', () => {
  it('keeps .aw-top-right and .aw-sheet overlap-free with 0 px horizontal overflow under German and 1.35x pseudo-locale', () => {
    const catalogs: readonly [string, MessageCatalog][] = [
      ['de', DE_MESSAGES],
      ['pseudo-1.35x', buildPseudoLocaleCatalog(1.35)],
    ];

    for (const [name, catalog] of catalogs) {
      for (const viewportWidth of [1440, 390]) {
        const { topRight, sheet } = mountLayoutFixture(catalog, viewportWidth);

        // No horizontal overflow inside .aw-top-right or .aw-sheet.
        expect(
          topRight.scrollWidth,
          `${name}@${viewportWidth}: .aw-top-right horizontal overflow`,
        ).toBeLessThanOrEqual(topRight.clientWidth + 1);
        expect(
          sheet.scrollWidth,
          `${name}@${viewportWidth}: .aw-sheet horizontal overflow`,
        ).toBeLessThanOrEqual(sheet.clientWidth + 1);

        // No sibling pill overlap inside .aw-top-right.
        const pills = Array.from(topRight.querySelectorAll<HTMLElement>('.aw-pill'));
        const pillRects = pills.map((p) => p.getBoundingClientRect());
        for (let i = 0; i < pillRects.length; i++) {
          const ri = pillRects[i] as DOMRect;
          expect(ri.right, `${name}@${viewportWidth}: pill ${i} clipped`).toBeLessThanOrEqual(
            viewportWidth + 0.5,
          );
          for (let j = i + 1; j < pillRects.length; j++) {
            const rj = pillRects[j] as DOMRect;
            expect(
              rectsOverlap(ri, rj),
              `${name}@${viewportWidth}: pill ${i} overlaps pill ${j}`,
            ).toBe(false);
          }
        }

        // No sibling row overlap inside .aw-sheet.
        const rows = Array.from(sheet.querySelectorAll<HTMLElement>('.aw-sheet-row'));
        const rowRects = rows.map((r) => r.getBoundingClientRect());
        for (let i = 0; i < rowRects.length; i++) {
          for (let j = i + 1; j < rowRects.length; j++) {
            expect(
              rectsOverlap(rowRects[i] as DOMRect, rowRects[j] as DOMRect),
              `${name}@${viewportWidth}: sheet row ${i} overlaps row ${j}`,
            ).toBe(false);
          }
        }

        hostEl?.remove();
        hostEl = null;
        styleEl?.remove();
        styleEl = null;
      }
    }
  });
});
