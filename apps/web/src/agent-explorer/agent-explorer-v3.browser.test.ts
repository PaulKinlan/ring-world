// Real Chromium browser test for `?flags=agent-explorer` v3:
// Verifies WCAG 2.2 AA contrast (>= 4.5:1) on pill, drawer, persona chips & Copy MCP Prompt button,
// exact bottom-center root anchor, 4 exploration personas, live "What the Agent Sees" readout,
// 1-click MCP Mission Prompt copy, capture-phase Escape, Clean View hiding, and full stop() cleanup.
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachAgentExplorer } from './boot.ts';

function parseRgba(css: string): [number, number, number, number] {
  const m = css.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const chan = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

function compositeOverDark([r, g, b, a]: [number, number, number, number]): [
  number,
  number,
  number,
] {
  return [r * a + 11 * (1 - a), g * a + 18 * (1 - a), b * a + 32 * (1 - a)];
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const bg = compositeOverDark(parseRgba(bgCss));
  const fgRgba = parseRgba(fgCss);
  const fg: [number, number, number] = [
    fgRgba[0] * fgRgba[3] + bg[0] * (1 - fgRgba[3]),
    fgRgba[1] * fgRgba[3] + bg[1] * (1 - fgRgba[3]),
    fgRgba[2] * fgRgba[3] + bg[2] * (1 - fgRgba[3]),
  ];
  const l1 = relLuminance(fg);
  const l2 = relLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('agent-explorer v3 (Chromium)', () => {
  it('renders WCAG AA personas, live perception readout, 1-click MCP prompt copy, Clean View hiding, and idempotent stop()', async () => {
    const spec = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const app = {
      spec,
      flags: ['agent-explorer'],
      sim: { send: () => {} },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 4_500, u: 0, h: 10 },
        look: [0, 0] as const,
      }),
    } as unknown as App;

    const copied: string[] = [];
    const ctrl = attachAgentExplorer(app, {
      pathname: '/r/island-three-banded',
      autoStartLoop: false,
      initialOpen: false,
      copyText: async (text) => {
        copied.push(text);
      },
    });

    try {
      const root = document.querySelector('.aw-ae-root') as HTMLElement | null;
      const pill = document.querySelector('.aw-ae-pill') as HTMLButtonElement | null;
      const drawer = document.querySelector('.aw-ae-drawer') as HTMLElement | null;
      expect(root).not.toBeNull();
      expect(pill).not.toBeNull();
      expect(drawer).not.toBeNull();
      expect(drawer?.hidden).toBe(true);

      const pillStyle = getComputedStyle(pill as HTMLElement);
      expect(contrastRatio(pillStyle.color, pillStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      // Open drawer via Alt+Shift+G
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'KeyG',
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(ctrl.open).toBe(true);
      expect(drawer?.hidden).toBe(false);

      // Spawn ground Scout over Window Strip -> clamps safely onto Land Strip and counts avoid.
      const scout = ctrl.spawn('scout');
      expect(scout).not.toBeNull();
      expect(scout?.stripStatus).toBe('land');
      expect(scout?.avoidedWindowStrips).toBeGreaterThanOrEqual(1);

      // Switch persona via drawer button
      const patrolBtn = document.querySelector(
        'button[data-persona="oneill_strip_patrol"]',
      ) as HTMLButtonElement | null;
      expect(patrolBtn).not.toBeNull();
      patrolBtn?.click();
      expect(ctrl.activePersonaId).toBe('oneill_strip_patrol');
      expect(patrolBtn?.getAttribute('aria-pressed')).toBe('true');

      const chipStyle = getComputedStyle(patrolBtn as HTMLElement);
      expect(contrastRatio(chipStyle.color, chipStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      // Verify live perception readout ("What the Agent Sees") + v5 World Signals doc -> win dedup
      const readout = document.querySelector('[data-ae-perception="readout"]');
      expect(readout?.textContent).toContain('What the Agent Sees');
      expect(readout?.textContent).toContain('Land Strip');
      expect(readout?.textContent).toContain("O'Neill Strip Patrol");

      document.dispatchEvent(
        new CustomEvent('arcward:building-enclosure', {
          bubbles: true,
          detail: { enclosureFactor: 0.9, hearthWarmth: 0.75, shelterLabel: 'Ridge Shelter' },
        }),
      );
      document.dispatchEvent(
        new CustomEvent('arcward:fauna-call', {
          bubbles: true,
          detail: { speciesId: 'reef-gull', callKind: 'contact', distanceM: 95 },
        }),
      );
      document.dispatchEvent(
        new CustomEvent('arcward:transit-relay-repaired', {
          bubbles: true,
          detail: { stationId: 'rim-hub-1', stage: 'online' },
        }),
      );
      expect(ctrl.worldSignals().receivedCount).toBe(3);
      const signalsEl = document.querySelector('[data-ae-metric="signals"]');
      expect(signalsEl?.textContent).toContain('Shelter:');
      expect(signalsEl?.textContent).toContain('Fauna: Reef Gull');
      expect(signalsEl?.textContent).toContain('Transit: Rim Hub 1 (online)');

      // Click 1-click Copy MCP Mission Prompt button & verify WCAG AA contrast
      const copyBtn = document.querySelector(
        'button[data-action="copy-mcp-prompt"]',
      ) as HTMLButtonElement | null;
      const copyStatus = document.querySelector('[data-ae-copy-status]');
      expect(copyBtn).not.toBeNull();
      const copyStyle = getComputedStyle(copyBtn as HTMLElement);
      expect(contrastRatio(copyStyle.color, copyStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      // Verify .aw-ae-copy-btn:hover contrast (>= 4.5:1) & complete forced-colors rules in injected stylesheet
      const styleText = document.getElementById('aw-agent-explorer-styles')?.textContent ?? '';
      const hoverMatch = styleText.match(
        /\.aw-ae-copy-btn:hover\s*\{[^}]*background:\s*#([0-9a-fA-F]{6})/,
      );
      expect(hoverMatch?.[1]).toBeTruthy();
      const hoverHex = hoverMatch?.[1] ?? '000000';
      const hoverRgb = `rgb(${Number.parseInt(hoverHex.slice(0, 2), 16)}, ${Number.parseInt(hoverHex.slice(2, 4), 16)}, ${Number.parseInt(hoverHex.slice(4, 6), 16)})`;
      expect(contrastRatio(copyStyle.color, hoverRgb)).toBeGreaterThanOrEqual(4.5);
      expect(styleText).toContain('ButtonFace');
      expect(styleText).toContain('ButtonText');
      expect(styleText).toContain('HighlightText');
      expect(styleText).toContain('outline: 2px solid Highlight');

      copyBtn?.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(copied).toHaveLength(1);
      expect(copied[0]).toContain("O'Neill Strip Patrol");
      expect(copied[0]).toContain('arcward_navigate_habitat');
      expect(copyStatus?.textContent).toBe('Copied MCP mission prompt');

      // Launch 4-Stop Scenic Circuit & verify live leg progress + 1-click Copy Agent Log (v4)
      const circuitBtn = document.querySelector(
        'button[data-action="scenic-circuit"]',
      ) as HTMLButtonElement | null;
      const circuitBar = document.querySelector('[data-ae-circuit="bar"]') as HTMLElement | null;
      const circuitStatus = document.querySelector('[data-ae-circuit-status]');
      expect(circuitBtn).not.toBeNull();
      circuitBtn?.click();
      expect(circuitBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(circuitBar?.hidden).toBe(false);
      expect(circuitStatus?.textContent).toContain('Stop 1/4');
      expect(circuitStatus?.textContent).toContain('Brg');

      const copyLogBtn = document.querySelector(
        'button[data-action="copy-agent-log"]',
      ) as HTMLButtonElement | null;
      expect(copyLogBtn).not.toBeNull();
      if (copyLogBtn) {
        const logBtnStyle = getComputedStyle(copyLogBtn);
        expect(
          contrastRatio(logBtnStyle.color, logBtnStyle.backgroundColor),
        ).toBeGreaterThanOrEqual(4.5);
        copyLogBtn.click();
      }
      await Promise.resolve();
      await Promise.resolve();
      expect(copied).toHaveLength(2);
      expect(copied[1]).toContain('# Arcward Agent Explorer Log');
      expect(copied[1]).toContain('Scenic Circuit: Stop 1/4');
      expect(copyStatus?.textContent).toBe('Copied agent log');

      // Capture-phase Escape closes drawer
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(ctrl.open).toBe(false);
      expect(drawer?.hidden).toBe(true);

      // Bottom HUD yield regression test (v4): lifts cleanly above .aw-toast.aw-show and 1/2-line .aw-p-audio-captions
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('14px');

      const toastEl = document.createElement('div');
      toastEl.className = 'aw-toast aw-show';
      toastEl.style.position = 'fixed';
      toastEl.style.left = '50%';
      toastEl.style.bottom = '64px';
      toastEl.style.transform = 'translateX(-50%)';
      toastEl.style.width = '220px';
      toastEl.style.height = '32px';

      const capWrap = document.createElement('div');
      capWrap.className = 'aw-p-audio-captions';
      capWrap.style.position = 'fixed';
      capWrap.style.left = '50%';
      capWrap.style.bottom = '14px';
      capWrap.style.transform = 'translateX(-50%)';
      const cap1 = document.createElement('div');
      cap1.className = 'aw-cap-pill';
      cap1.style.width = '220px';
      cap1.style.height = '32px';
      const cap2 = document.createElement('div');
      cap2.className = 'aw-cap-pill';
      cap2.style.width = '220px';
      cap2.style.height = '32px';

      try {
        document.body.appendChild(toastEl);
        expect(getComputedStyle(root as HTMLElement).bottom).toBe('108px');
        expect((root as HTMLElement).getBoundingClientRect().bottom).toBeLessThanOrEqual(
          toastEl.getBoundingClientRect().top,
        );
        toastEl.remove();
        expect(getComputedStyle(root as HTMLElement).bottom).toBe('14px');

        // Empty dormant `.aw-p-audio-captions` must keep `.aw-ae-root` at `bottom: 14px`.
        document.body.appendChild(capWrap);
        expect(getComputedStyle(root as HTMLElement).bottom).toBe('14px');

        // Active bare captions toggle lifts `.aw-ae-root` to `64px` (and `112px` when paired with `.aw-toast.aw-show`).
        const capToggle = document.createElement('button');
        capToggle.className = 'aw-cap-toggle';
        capToggle.textContent = 'Captions: On';
        capWrap.appendChild(capToggle);
        expect(getComputedStyle(root as HTMLElement).bottom).toBe('64px');

        document.body.appendChild(toastEl);
        expect(getComputedStyle(root as HTMLElement).bottom).toBe('112px');
        toastEl.remove();
        expect(getComputedStyle(root as HTMLElement).bottom).toBe('64px');

        capWrap.appendChild(cap1);
        expect(getComputedStyle(root as HTMLElement).bottom).toBe('116px');
        expect((root as HTMLElement).getBoundingClientRect().bottom).toBeLessThanOrEqual(
          capWrap.getBoundingClientRect().top,
        );

        capWrap.appendChild(cap2);
        expect(getComputedStyle(root as HTMLElement).bottom).toBe('152px');
        expect((root as HTMLElement).getBoundingClientRect().bottom).toBeLessThanOrEqual(
          capWrap.getBoundingClientRect().top,
        );

        toastEl.style.bottom = '152px';
        document.body.appendChild(toastEl);
        expect(getComputedStyle(root as HTMLElement).bottom).toBe('196px');
        expect((root as HTMLElement).getBoundingClientRect().bottom).toBeLessThanOrEqual(
          toastEl.getBoundingClientRect().top,
        );

        toastEl.remove();
        capWrap.remove();
        expect(getComputedStyle(root as HTMLElement).bottom).toBe('14px');
      } finally {
        toastEl.remove();
        capWrap.remove();
      }

      // Clean View hides root cleanly (html.aw-clean & body.aw-clean)
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(root as HTMLElement).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');

      document.body.classList.add('aw-clean');
      expect(getComputedStyle(root as HTMLElement).display).toBe('none');
      document.body.classList.remove('aw-clean');
    } finally {
      ctrl.stop();
    }

    expect(document.querySelector('.aw-ae-root')).toBeNull();
    expect(document.getElementById('aw-agent-explorer-styles')).toBeNull();
  });
});
