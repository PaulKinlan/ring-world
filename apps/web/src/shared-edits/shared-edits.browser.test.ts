import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import { attachSharedEdits } from './boot.ts';
import { SHARED_EDITS_OP_EVENT } from './types.ts';

function makeFakeApp(): App {
  const live: LiveViewPose = {
    tick: 1,
    pos: { ts0: 0, s: 96, u: 32, h: 8 },
    look: [0, 0],
  };
  return {
    spec: {
      gen: '1',
      name: 'amber-arch',
      seed: 0x42n,
      ringClass: 'bishop',
      radiusM: 41_721,
      widthM: 64_000,
      circumferenceM: 262_144,
      rimWallHeightM: 64_000,
      gravityG: 1,
      spinMps: 1000,
      rotationS: 1000,
      star: {
        starClass: 'yellow',
        luminositySun: 1,
        colorRGB: [1, 1, 1],
        angularRadiusRad: 0.0046,
      },
      light: {
        kind: 'squares',
        plates: { count: 8, plateRadiusM: 1e6, angularLength: 0.25, periodS: 86_400, phase: 0 },
      },
      oceanFraction: 0.4,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
      condition: 'pristine',
    } as RingSpec,
    readLiveView: () => live,
    onRingChange: () => () => {},
  } as unknown as App;
}

describe('shared-edits HUD (browser)', () => {
  it('mounts WCAG pill & drawer, handles Alt+Shift+X, Escape, key isolation, rollback & clean teardown', async () => {
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/edits')) {
        return new Response(
          JSON.stringify({ ok: false, code: 'protected_zone', error: 'spawn protected' }),
          { status: 403 },
        );
      }
      return new Response(JSON.stringify({ snapshot: null, ops: [], nextSeq: 0 }), { status: 200 });
    }) as unknown as typeof fetch;

    const ctrl = attachSharedEdits(makeFakeApp(), {
      pathname: '/w/amber-arch',
      origin: 'https://arcward.app',
      fetchFn,
      pollIntervalMs: 0,
    });

    const root = document.querySelector<HTMLElement>('[data-panel="shared-edits"]');
    const pill = root?.querySelector<HTMLButtonElement>('.aw-se-pill');
    const drawer = root?.querySelector<HTMLDivElement>('.aw-se-drawer');
    expect(root).toBeTruthy();
    expect(pill).toBeTruthy();
    expect(drawer?.hidden).toBe(true);

    // Docked centered below COMPASS clear of .aw-bottom-left TIME/Walk panels and bottom-right PRIVACY.
    const styleEl = document.head.querySelector('style[data-aw-shared-edits-style="1"]');
    expect(styleEl?.textContent).toContain('top: 60px;');
    expect(styleEl?.textContent).toContain('left: 50%;');
    expect(styleEl?.textContent).toContain('transform: translateX(-50%);');

    // Alt+Shift+X opens drawer; bare KeyX is ignored
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', bubbles: true }));
    expect(drawer?.hidden).toBe(true);
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyX', altKey: true, shiftKey: true, bubbles: true }),
    );
    expect(ctrl.open).toBe(true);
    expect(drawer?.hidden).toBe(false);

    // WASD inside drawer stops bubbling; Escape closes drawer cleanly
    let leakedW = false;
    const onWinKey = (e: KeyboardEvent) => {
      if (e.code === 'KeyW') leakedW = true;
    };
    window.addEventListener('keydown', onWinKey);
    drawer?.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true }));
    expect(leakedW).toBe(false);
    window.removeEventListener('keydown', onWinKey);

    drawer?.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(ctrl.open).toBe(false);
    expect(drawer?.hidden).toBe(true);

    // Submitting via CustomEvent triggers 403 protected-zone rollback & shows polite notice
    document.dispatchEvent(
      new CustomEvent(SHARED_EDITS_OP_EVENT, {
        detail: {
          kind: 'dig',
          action: 'carve',
          entityId: 'dig-1',
          payload: { pos: { ts0: 0, s: 96, u: 32, h: 8 }, radiusM: 1.2 },
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 30));
    const notice = root?.querySelector('.aw-se-notice')?.textContent ?? '';
    expect(notice).toContain('protected 35 m');

    // Clean teardown removes root & ref-counted <style>
    ctrl.stop();
    expect(document.querySelector('[data-panel="shared-edits"]')).toBeNull();
    expect(document.querySelector('style[data-aw-shared-edits-style]')).toBeNull();
  });
});
