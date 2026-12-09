import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mountScriptDecoderPanel } from './panel.ts';
import { renderGlyphSvg } from './svg.ts';
import {
  SCRIPT_DECODER_ACTION_EVENT,
  SCRIPT_DECODER_EVENT,
  SCRIPT_DECODER_READY_EVENT,
  type ScriptDecoderActionDetail,
  type ScriptDecoderPanelDetail,
  UI_LORE_CONCEPT_IDS,
  type UiBuilderGlyph,
} from './types.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const chan = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (chan[0] ?? 0) + 0.7152 * (chan[1] ?? 0) + 0.0722 * (chan[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relLuminance(parseRgb(fg));
  const l2 = relLuminance(parseRgb(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function makeSampleGlyphs(decodedFirstN: number): UiBuilderGlyph[] {
  return UI_LORE_CONCEPT_IDS.map((concept, idx) => ({
    concept,
    decoded: idx < decodedFirstN,
    sightings: idx < decodedFirstN ? 3 + (idx % 4) : idx % 2,
    strokes: [
      { kind: 'line', x1: 0.15, y1: 0.2, x2: 0.85, y2: 0.8 },
      { kind: 'arc', cx: 0.5, cy: 0.5, r: 0.28, startRad: 0, endRad: Math.PI },
      { kind: 'dot', cx: 0.5, cy: 0.25, r: 0.07 },
    ],
  }));
}

describe('ui/panels/script-decoder Chromium (#1297)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it('stays dormant with zero DOM nodes until activated, renders procedural SVGs cleanly without innerHTML, meets WCAG AA >= 4.5:1, and supports filtering/study actions', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
    };
    document.addEventListener(SCRIPT_DECODER_READY_EVENT, onReady);
    cleanups.push(() => document.removeEventListener(SCRIPT_DECODER_READY_EVENT, onReady));

    const actions: ScriptDecoderActionDetail[] = [];
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<ScriptDecoderActionDetail>).detail);
    };
    document.addEventListener(SCRIPT_DECODER_ACTION_EVENT, onAction);
    cleanups.push(() => document.removeEventListener(SCRIPT_DECODER_ACTION_EVENT, onAction));

    // Verify SVG helper renders fallback diamond when strokes are empty.
    const emptySvg = renderGlyphSvg(document, []);
    expect(emptySvg.querySelector('polygon')).not.toBeNull();

    const wrap = document.createElement('div');
    wrap.className = 'aw-ui';
    const host = document.createElement('section');
    wrap.append(host);
    document.body.append(wrap);
    cleanups.push(() => wrap.remove());

    const handle = mountScriptDecoderPanel(host);
    cleanups.push(() => handle.destroy());

    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);

    document.dispatchEvent(
      new CustomEvent<ScriptDecoderPanelDetail>(SCRIPT_DECODER_EVENT, {
        detail: {
          active: true,
          openDialog: true,
          ringLabel: 'amber-reach',
          styleFamily: 'lattice',
          ageBillionsY: 1.85,
          glyphs: makeSampleGlyphs(6),
          inscriptions: [
            {
              siteId: 'ruin-a1',
              bearing: 'spinward',
              distanceKm: 42,
              targetKind: 'station',
              tokens: [
                { concept: 'station', decoded: true, label: 'Station' },
                { concept: 'vault', decoded: false, label: '?' },
              ],
              text: 'Station · ?',
            },
          ],
          events: [
            {
              id: 'ev-1',
              yearsAgoB: 1.85,
              headline: 'Foundation lattice sealed across datum band',
              concept: 'foundation',
            },
          ],
        },
      }),
    );

    expect(host.hidden).toBe(false);
    expect(host.querySelector('.aw-decoder-count')?.textContent).toBe('6/24');

    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-decoder-dialog');
    expect(dialog?.open).toBe(true);
    expect(dialog?.querySelectorAll('input[type="text"], textarea')).toHaveLength(0);
    expect(dialog?.querySelectorAll('.aw-decoder-card')).toHaveLength(24);
    expect(dialog?.querySelectorAll('.aw-decoder-card svg line')).toHaveLength(24);
    expect(dialog?.querySelectorAll('.aw-decoder-card svg path')).toHaveLength(24);
    expect(dialog?.querySelectorAll('.aw-decoder-card svg circle')).toHaveLength(24);

    // Filter tabs switch cleanly between Decoded (6) and Undecoded (18).
    const tabBtns = [
      ...(dialog?.querySelectorAll<HTMLButtonElement>('button.aw-decoder-tab') ?? []),
    ];
    tabBtns[1]?.click();
    expect(dialog?.querySelectorAll('.aw-decoder-card')).toHaveLength(6);
    tabBtns[2]?.click();
    expect(dialog?.querySelectorAll('.aw-decoder-card')).toHaveLength(18);
    tabBtns[0]?.click();
    expect(dialog?.querySelectorAll('.aw-decoder-card')).toHaveLength(24);

    // WCAG 2.2 AA contrast checks over solid dialog/button surfaces.
    const dlgBg = getComputedStyle(dialog as HTMLElement).backgroundColor;
    const titleEl = dialog?.querySelector<HTMLElement>('.aw-decoder-title');
    const subEl = dialog?.querySelector<HTMLElement>('.aw-decoder-sub');
    const cardBtn = dialog?.querySelector<HTMLButtonElement>('button.aw-decoder-card');
    const studyBtn = dialog?.querySelector<HTMLButtonElement>('button.aw-decoder-study');
    expect(titleEl && contrastRatio(getComputedStyle(titleEl).color, dlgBg)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(subEl && contrastRatio(getComputedStyle(subEl).color, dlgBg)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(
      cardBtn &&
        contrastRatio(getComputedStyle(cardBtn).color, getComputedStyle(cardBtn).backgroundColor),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      studyBtn &&
        contrastRatio(getComputedStyle(studyBtn).color, getComputedStyle(studyBtn).backgroundColor),
    ).toBeGreaterThanOrEqual(4.5);

    studyBtn?.click();
    expect(actions).toEqual([{ action: 'study-inscription', siteId: 'ruin-a1' }]);

    // .aw-clean auto-hides the panel via CSS.
    wrap.classList.add('aw-clean');
    expect(getComputedStyle(host).display).toBe('none');
    wrap.classList.remove('aw-clean');
    expect(getComputedStyle(host).display).not.toBe('none');

    // Deactivating closes dialog and hides host.
    document.dispatchEvent(
      new CustomEvent<ScriptDecoderPanelDetail>(SCRIPT_DECODER_EVENT, {
        detail: { active: false },
      }),
    );
    expect(dialog?.open).toBe(false);
    expect(host.hidden).toBe(true);
  });

  it('meets < 0.01 ms dormant and < 0.15 ms active update budgets via measureBudget', async () => {
    const host = document.createElement('section');
    document.body.append(host);
    cleanups.push(() => host.remove());
    const handle = mountScriptDecoderPanel(host);
    cleanups.push(() => handle.destroy());

    const N = 250;
    const dormant = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          handle.render?.(new Set());
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const dormantPerCallMs = dormant.normalisedMs / N;

    const glyphs = makeSampleGlyphs(12);
    const active = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          handle.applySnapshot({
            active: true,
            ringLabel: 'amber-reach',
            styleFamily: 'lattice',
            ageBillionsY: 1.85,
            glyphs,
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const activePerCallMs = active.normalisedMs / N;

    console.log(
      `[script-decoder/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.010 ms), active=${activePerCallMs.toFixed(5)} ms (budget 0.150 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    // Real budgets: dormant < 0.01 ms, active < 0.15 ms (10x CI guard per AGENTS.md rule 9).
    expect(dormantPerCallMs).toBeLessThan(0.1);
    expect(activePerCallMs).toBeLessThan(1.5);
  });

  it('releases pointer lock and held game input when opening the script decoder dialog (#1510)', () => {
    const host = document.createElement('section');
    document.body.append(host);
    cleanups.push(() => host.remove());
    let exits = 0;
    let releases = 0;
    const handle = mountScriptDecoderPanel(host, {
      exitPointerLock: () => {
        exits++;
      },
      releaseGameInput: () => {
        releases++;
      },
    });
    cleanups.push(() => handle.destroy());

    handle.applySnapshot({
      active: true,
      openDialog: true,
      ringLabel: 'amber-reach',
      styleFamily: 'lattice',
      ageBillionsY: 1.85,
      glyphs: makeSampleGlyphs(4),
    });
    expect(exits).toBe(1);
    expect(releases).toBe(1);
  });
});
