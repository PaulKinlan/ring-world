import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { discoverPanels } from '../../mount.ts';
import { mountFake } from '../../test-mount.ts';
import {
  CAVES_HUD_ACTION_EVENT,
  CAVES_HUD_EVENT,
  CAVES_HUD_READY_EVENT,
  type CavesHudActionDetail,
  type CavesHudDetail,
} from './types.ts';

function parseRgba(css: string): [number, number, number, number] {
  const m = css.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function relLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const [fr, fg, fb] = parseRgba(fgCss);
  const [br, bg, bb, ba] = parseRgba(bgCss);
  const cr = br * ba + 255 * (1 - ba);
  const cg = bg * ba + 255 * (1 - ba);
  const cb = bb * ba + 255 * (1 - ba);
  const l1 = relLuminance(fr, fg, fb);
  const l2 = relLuminance(cr, cg, cb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function sendCaves(detail: CavesHudDetail): void {
  document.dispatchEvent(new CustomEvent(CAVES_HUD_EVENT, { detail }));
}

describe('ui-caves-hud subterranean HUD (?flags=caves-lighting)', () => {
  it('stays completely dormant (hidden, 0 DOM nodes, 0 styles) until CAVES_HUD_EVENT fires', () => {
    const meta = discoverPanels().find((p) => p.id === 'caves-hud');
    expect(meta).toBeDefined();
    expect(meta?.area).toBe('bottom-left');
    expect(meta?.order).toBe(35);

    const { panel, ui } = mountFake();
    const el = panel('caves-hud');
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);

    ui.update({ altitudeM: 2.0 });
    ui.flush();
    expect(el.hidden).toBe(true);
    expect(el.childElementCount).toBe(0);
  });

  it('emits READY handshake and renders flooded/deep telemetry on replay', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
      sendCaves({
        active: true,
        depthBelowM: 42,
        enclosure: 0.88,
        flooded: true,
        waterDepthM: 1.4,
        shaftKind: 'sinkhole',
        nearestShaftDistM: 185,
        shaftBearingDeg: 90,
        skylightLux: 0.14,
        headlampOn: true,
        headlampCharge: 0.78,
      });
    };
    document.addEventListener(CAVES_HUD_READY_EVENT, onReady);
    try {
      const { panel } = mountFake();
      const el = panel('caves-hud');
      expect(readyCount).toBe(1);
      expect(el.hidden).toBe(false);
      expect(el.querySelector('.aw-ch-depth')?.textContent).toBe('-42 m ↓');
      expect(el.querySelector('.aw-ch-status')?.textContent).toBe('Flooded Chamber');
      expect(el.querySelector('.aw-ch-status')?.getAttribute('data-hazard')).toBe('flooded');
      expect(el.querySelector('.aw-ch-shaft')?.textContent).toBe('Sinkhole Shaft 185 m E');
      expect(el.querySelector('.aw-ch-sub')?.textContent).toBe('Flooded 1.4 m · Lamp 78%');
    } finally {
      document.removeEventListener(CAVES_HUD_READY_EVENT, onReady);
    }
  });

  it('enforces WCAG AA contrast, forced-colors, reduced-motion, Clean View, actions, throttled live region, and < 0.15 ms Rule-9 budget', async () => {
    const actions: CavesHudActionDetail[] = [];
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<CavesHudActionDetail>).detail);
    };
    document.addEventListener(CAVES_HUD_ACTION_EVENT, onAction);

    try {
      const { panel, ui } = mountFake();
      const el = panel('caves-hud');

      sendCaves({
        active: true,
        depthBelowM: 58,
        enclosure: 0.85,
        shaftKind: 'starwell',
        nearestShaftDistM: 320,
        shaftBearingDeg: 0,
        skylightLux: 0.03,
        headlampOn: false,
        headlampCharge: 0.9,
      });
      expect(el.hidden).toBe(false);

      const depth = el.querySelector<HTMLElement>('.aw-ch-depth') as HTMLElement;
      const status = el.querySelector<HTMLElement>('.aw-ch-status') as HTMLElement;
      const live = el.querySelector<HTMLElement>('.aw-ch-live') as HTMLElement;
      const lampBtn = el.querySelector<HTMLButtonElement>(
        '[data-action="toggle-headlamp"]',
      ) as HTMLButtonElement;
      const pingBtn = el.querySelector<HTMLButtonElement>(
        '[data-action="ping-shaft"]',
      ) as HTMLButtonElement;

      expect(status.getAttribute('data-hazard')).toBe('low-lamp');
      expect(live.textContent).toBe('Darkness Alert, -58 m ↓, Starwell Opening 320 m N');

      // Depth jitter in same hazard/shaft must not re-announce via aria-live.
      sendCaves({
        active: true,
        depthBelowM: 59,
        enclosure: 0.86,
        shaftKind: 'starwell',
        nearestShaftDistM: 315,
        shaftBearingDeg: 0,
        skylightLux: 0.03,
        headlampOn: false,
        headlampCharge: 0.9,
      });
      expect(depth.textContent).toBe('-59 m ↓');
      expect(live.textContent).toBe('Darkness Alert, -58 m ↓, Starwell Opening 320 m N');

      const lampRect = lampBtn.getBoundingClientRect();
      expect(lampRect.width).toBeGreaterThanOrEqual(24);
      expect(lampRect.height).toBeGreaterThanOrEqual(24);
      lampBtn.click();
      pingBtn.click();
      expect(actions).toEqual([
        { action: 'toggle-headlamp', headlampOn: true },
        { action: 'ping-shaft', headlampOn: true },
      ]);
      expect(lampBtn.getAttribute('aria-pressed')).toBe('true');

      const bgCss = getComputedStyle(el).backgroundColor;
      expect(contrastRatio(getComputedStyle(depth).color, bgCss)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(getComputedStyle(status).color, bgCss)).toBeGreaterThanOrEqual(4.5);

      const sheet = el.querySelector('style')?.sheet;
      const rules = [...(sheet?.cssRules ?? [])].filter(
        (r): r is CSSMediaRule => r instanceof CSSMediaRule,
      );
      expect(rules.some((r) => r.conditionText.includes('prefers-reduced-motion'))).toBe(true);
      expect(rules.some((r) => r.conditionText.includes('forced-colors'))).toBe(true);

      ui.toggleCleanView?.(true);
      expect(getComputedStyle(el).display).toBe('none');
      ui.toggleCleanView?.(false);
      expect(getComputedStyle(el).display).not.toBe('none');
      sendCaves({ active: true, visible: false });
      expect(el.hidden).toBe(true);
      sendCaves({ active: true, visible: true });
      expect(el.hidden).toBe(false);

      // Rule-9 telemetry update budget: real <= 0.15 ms/update; 10x CI cap 1.5 ms/update.
      const N = 200;
      const m = await measureBudget(
        () => {
          for (let i = 0; i < N; i++) {
            sendCaves({
              active: true,
              depthBelowM: 10 + (i % 60),
              enclosure: 0.3 + (i % 7) * 0.1,
              shaftKind: i % 2 === 0 ? 'sinkhole' : 'starwell',
              nearestShaftDistM: 100 + i * 5,
              shaftBearingDeg: (i * 20) % 360,
              skylightLux: (i % 10) * 0.1,
              headlampOn: i % 2 === 0,
              headlampCharge: 0.85,
            });
          }
        },
        { rounds: 5, warmups: 1, pauseMs: 10 },
      );
      const perUpdateNormMs = m.normalisedMs / N;
      console.info(
        `[ui-caves-hud] update: raw=${(m.ms / N).toFixed(4)} ms norm=${perUpdateNormMs.toFixed(4)} ms/update (factor ${m.runnerFactor.toFixed(2)}, real budget 0.15 ms)`,
      );
      expect(perUpdateNormMs).toBeLessThan(1.5);

      ui.destroy();
      sendCaves({ active: true, depthBelowM: 99, flooded: true });
      expect(depth.textContent).not.toBe('-99 m ↓');
    } finally {
      document.removeEventListener(CAVES_HUD_ACTION_EVENT, onAction);
    }
  });
});
