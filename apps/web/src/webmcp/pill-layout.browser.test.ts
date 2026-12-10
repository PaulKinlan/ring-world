// Real Chromium layout regression test for `.aw-webmcp-pill` top-center stacking
// against `.aw-oneill-pill`, `.aw-first-light`, `.aw-sd-host`, and `.aw-se-root`
// plus forced-colors stylesheet parity (caught live on Apple Metal 3 at 1440x900).
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachWebMcp } from './boot.ts';
import type { ModelContextLike } from './types.ts';

function makePill(className: string, topPx: number, hidden = false): HTMLDivElement {
  const el = document.createElement('div');
  el.className = className;
  el.style.position = 'fixed';
  el.style.top = `${topPx}px`;
  el.style.left = '50%';
  el.style.transform = 'translateX(-50%)';
  el.style.width = '180px';
  el.style.height = '32px';
  if (hidden) el.setAttribute('hidden', '');
  document.body.appendChild(el);
  return el;
}

describe('webmcp pill top-center stacking (Chromium 1440x900)', () => {
  it('yields cleanly below shared-edits, shared-directory, first-light, and oneill pills with 0px overlap', async () => {
    await page.viewport(1440, 900);
    const spec = ringSpecFromName('amber-hollow').spec;
    const modelContext: ModelContextLike = {
      registerTool() {},
      unregisterTool() {},
    };
    const app = {
      spec,
      readLiveView: () => ({
        pos: { ts0: 0, s: 120, u: 0, h: 40 },
        yaw: 0,
        pitch: 0,
        mode: 'walk',
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 120, u: 0, h: 40 },
        yaw: 0,
        pitch: 0,
        mode: 'walk',
      }),
    } as unknown as App;

    const ctrl = attachWebMcp(app, { doc: document, win: window, modelContext });
    const created: HTMLElement[] = [];
    try {
      const pill = document.querySelector<HTMLElement>('.aw-webmcp-pill');
      expect(pill).not.toBeNull();
      if (!pill) return;

      // Alone: sits at top: 60px below compass.
      expect(Math.round(pill.getBoundingClientRect().top)).toBe(60);

      // 1 peer (`shared-edits` at 60px): yields to 108px with 0px overlap.
      const se = makePill('aw-se-root', 60);
      created.push(se);
      expect(Math.round(pill.getBoundingClientRect().top)).toBe(108);
      expect(pill.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        se.getBoundingClientRect().bottom,
      );

      // Hidden peers do not push `.aw-webmcp-pill` down.
      const sdHidden = makePill('aw-sd-host', 60, true);
      created.push(sdHidden);
      expect(Math.round(pill.getBoundingClientRect().top)).toBe(108);

      // 2 peers (`shared-directory` + `shared-edits`): yields to 152px.
      sdHidden.removeAttribute('hidden');
      se.style.top = '108px';
      expect(Math.round(pill.getBoundingClientRect().top)).toBe(152);
      expect(pill.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        se.getBoundingClientRect().bottom,
      );

      // 3 peers (+ `oneill-pill`): yields to 196px.
      const oneill = makePill('aw-oneill-pill', 60);
      created.push(oneill);
      sdHidden.style.top = '108px';
      se.style.top = '152px';
      expect(Math.round(pill.getBoundingClientRect().top)).toBe(196);
      expect(pill.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        se.getBoundingClientRect().bottom,
      );

      // 4 peers (+ `first-light`): yields to 240px.
      const firstLight = makePill('aw-first-light', 108);
      created.push(firstLight);
      sdHidden.style.top = '152px';
      se.style.top = '196px';
      expect(Math.round(pill.getBoundingClientRect().top)).toBe(240);
      expect(pill.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        se.getBoundingClientRect().bottom,
      );

      // Verify Clean View (html.aw-clean + body.aw-clean) hides pill cleanly.
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(pill).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');

      document.body.classList.add('aw-clean');
      expect(getComputedStyle(pill).display).toBe('none');
      document.body.classList.remove('aw-clean');

      // Verify forced-colors stylesheet rules are present with :disabled & zero !important.
      const styleEl = document.getElementById('aw-webmcp-style');
      expect(styleEl?.textContent).not.toContain('!important');
      expect(styleEl?.textContent).toContain('@media (forced-colors: active)');
      expect(styleEl?.textContent).toContain('ButtonFace');
      expect(styleEl?.textContent).toContain('GrayText');
      expect(styleEl?.textContent).toContain('Highlight');
    } finally {
      for (const el of created) el.remove();
      document.documentElement.classList.remove('aw-clean');
      document.body.classList.remove('aw-clean');
      ctrl.stop();
    }
    expect(document.getElementById('aw-webmcp-style')).toBeNull();
  });
});
