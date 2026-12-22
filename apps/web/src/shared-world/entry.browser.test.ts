import { parseAddress } from '@arcward/address';
import { ringKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppViewSnapshot } from '../app.ts';
import { addressFromView, buildRing, placeFromAddress, sectorOf, timeForT } from '../world.ts';
import { attachSharedWorldEntry } from './entry.ts';

function visibleRect(el: Element | null): DOMRect | null {
  if (!el) return null;
  if (el.closest('[hidden], .aw-clean')) return null;
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return null;
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1 ? r : null;
}

function rectsOverlap(a: DOMRect, b: DOMRect, tol = 2): boolean {
  return !(
    a.right <= b.left + tol ||
    b.right <= a.left + tol ||
    a.bottom <= b.top + tol ||
    b.bottom <= a.top + tol
  );
}

function makeBrowserApp(opts: {
  ring: string;
  shared: boolean;
  ts0?: number;
  s?: number;
  u?: number;
  t?: number;
  yawDeg?: number;
  pitchDeg?: number;
}): { app: App; sector: string } {
  const { spec } = buildRing(opts.ring, {}, { classAtmosphere: true });
  const pos = { ts0: opts.ts0 ?? 16, s: opts.s ?? 12.25, u: opts.u ?? -30.5, h: 0 };
  const sec = sectorOf(spec, pos);
  const fullAddr = parseAddress(
    `/${opts.shared ? 'w' : 'r'}/${opts.ring}/${sec.sector}/${sec.x},${sec.y}?t=${opts.t ?? 0.48}&look=${opts.yawDeg ?? 180},${opts.pitchDeg ?? -8}`,
  );
  if ('error' in fullAddr) throw new Error(fullAddr.error);
  const place = placeFromAddress(spec, fullAddr);
  if (!place) throw new Error('missing placeFromAddress');
  const view: AppViewSnapshot = {
    pos: place.pos,
    look: [place.look[0], place.look[1]],
    timeS: timeForT(spec, place.pos, fullAddr.t ?? 0.48),
    mode: 'walk',
  };
  const app = {
    spec,
    address: fullAddr,
    flags: fullAddr.flags,
    hub: {} as App['hub'],
    started: Promise.resolve(true),
    firstFrame: Promise.resolve(),
    readCurrentView: () => view,
    readLiveView: () => ({ tick: 1, pos: view.pos, look: view.look }),
    onRingChange: () => () => {},
    stop: () => {},
  } as unknown as App;
  return { app, sector: sec.sector };
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  document.documentElement.classList.remove('aw-clean');
  document.body.classList.remove('aw-clean');
  vi.restoreAllMocks();
});

describe('shared-world entry browser checks (#5909)', () => {
  it('stays zero-network on /r/, reveals directory explorer count on open, preserves place/look, supports 1-click Back to solo, and clears HUD on 1440x900 + phone landscape', async () => {
    const { app, sector } = makeBrowserApp({
      ring: 'amber-hollow',
      shared: false,
      ts0: 22,
      s: 8.5,
      u: -14.25,
      t: 0.625,
      yawDeg: 145,
      pitchDeg: 10,
    });
    const appSpec = app.spec;
    if (!appSpec) throw new Error('missing app.spec');
    const fetchSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            worlds: [
              {
                ringKey: ringKey(appSpec),
                worldOpCount: 3,
                editOpCount: 1,
                regionCount: 1,
                lastActivityMs: Date.now(),
                explorerCount: 4,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    const navigated: string[] = [];

    let ctrl: ReturnType<typeof attachSharedWorldEntry> | undefined;
    ctrl = attachSharedWorldEntry(app, {
      pathname: '/r/amber-hollow',
      fetchFn: fetchSpy as unknown as typeof fetch,
      navigate: (u) => navigated.push(u),
    });
    cleanups.push(() => ctrl?.stop());

    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Mount real-geometry centered compass (x=302..542, y=12..65.6 at 844x390) and verify 0px overlap
    // on wide desktop (1440x900), narrow fine-pointer desktop (844x390), GPU recovery state, and portrait phone (390x844).
    const compass = document.createElement('div');
    compass.className = 'aw-panel aw-p-compass';
    compass.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:240px;height:53.6px;z-index:30;';
    document.body.appendChild(compass);
    cleanups.push(() => compass.remove());

    for (const [w, h] of [
      [1440, 900],
      [844, 390],
    ] as const) {
      await page.viewport(w, h);
      await new Promise((r) => setTimeout(r, 20));
      const pill = document.querySelector<HTMLButtonElement>('.aw-sw-entry__pill');
      const pillRect = visibleRect(pill);
      const compassRect = visibleRect(compass);
      expect(pillRect, `pill must be visible at ${w}x${h}`).not.toBeNull();
      expect(compassRect).not.toBeNull();
      if (!pillRect || !compassRect) throw new Error('missing rect');
      expect(
        rectsOverlap(pillRect, compassRect, 0),
        `overlap with compass at ${w}x${h} (pill top=${pillRect.top}, compass bottom=${compassRect.bottom})`,
      ).toBe(false);
      expect(pillRect.top).toBeGreaterThanOrEqual(compassRect.bottom);
      expect(pillRect.left).toBeGreaterThanOrEqual(0);
      expect(pillRect.right).toBeLessThanOrEqual(w);
      expect(pillRect.bottom).toBeLessThanOrEqual(h);
    }

    // Narrow desktop 844x390 GPU device-loss recovery state: visible #boot-message banner must not
    // obscure Explore with others, and both must stay clear of the compass and inside the viewport (#6601).
    await page.viewport(844, 390);
    const bootMsg = document.createElement('div');
    bootMsg.id = 'boot-message';
    bootMsg.dataset.kind = 'error';
    bootMsg.textContent = 'The renderer stopped: device lost (destroyed)';
    bootMsg.style.cssText =
      'position:fixed;left:50%;top:68px;transform:translateX(-50%);z-index:28;box-sizing:border-box;max-width:min(36rem,calc(100vw - 2rem));padding:0.75rem 1rem;font:15px/1.45 system-ui,sans-serif;';
    document.body.appendChild(bootMsg);
    cleanups.push(() => bootMsg.remove());
    await new Promise((r) => setTimeout(r, 20));
    {
      const pillEl = document.querySelector<HTMLButtonElement>('.aw-sw-entry__pill');
      const pillRect = visibleRect(pillEl);
      const compassRect = visibleRect(compass);
      const msgRect = visibleRect(bootMsg);
      expect(pillRect).not.toBeNull();
      expect(compassRect).not.toBeNull();
      expect(msgRect).not.toBeNull();
      if (!pillRect || !compassRect || !msgRect) throw new Error('missing recovery rect');
      expect(rectsOverlap(pillRect, compassRect, 0), 'recovery overlap with compass').toBe(false);
      expect(rectsOverlap(pillRect, msgRect, 0), 'recovery overlap with #boot-message').toBe(false);
      expect(pillRect.top).toBeGreaterThanOrEqual(msgRect.bottom);
      expect(pillRect.bottom).toBeLessThanOrEqual(390);
    }
    bootMsg.remove();

    // Phone landscape 844x390 with .aw-ui.aw-phone (compass hidden): entry compacts to top: 52px.
    const phoneUi = document.createElement('div');
    phoneUi.className = 'aw-ui aw-phone';
    document.body.appendChild(phoneUi);
    cleanups.push(() => phoneUi.remove());
    await new Promise((r) => setTimeout(r, 20));
    {
      const pillEl = document.querySelector<HTMLButtonElement>('.aw-sw-entry__pill');
      const pillRect = visibleRect(pillEl);
      expect(pillRect).not.toBeNull();
      expect(pillRect?.top).toBeCloseTo(52, 1);
    }
    phoneUi.remove();

    // Phone portrait 390x844: pill stays cleanly inside viewport bounds.
    await page.viewport(390, 844);
    await new Promise((r) => setTimeout(r, 20));
    {
      const pillEl = document.querySelector<HTMLButtonElement>('.aw-sw-entry__pill');
      const pillRect = visibleRect(pillEl);
      expect(pillRect).not.toBeNull();
      if (!pillRect) throw new Error('missing portrait rect');
      expect(pillRect.left).toBeGreaterThanOrEqual(0);
      expect(pillRect.right).toBeLessThanOrEqual(390);
      expect(pillRect.bottom).toBeLessThanOrEqual(844);
    }

    // Restore 844x390 narrow desktop and verify opened disclosure card stays inside viewport height.
    await page.viewport(844, 390);
    await new Promise((r) => setTimeout(r, 20));

    // Keyboard/pointer open fetches /_/w/directory once and shows explorer count.
    const pill = document.querySelector<HTMLButtonElement>('.aw-sw-entry__pill');
    if (!pill) throw new Error('missing pill');
    pill.focus();
    pill.click();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => {
      const count = document.querySelector<HTMLElement>('.aw-sw-entry__count');
      expect(count?.hidden).toBe(false);
      expect(count?.textContent).toBe('4 explorers on this ring');
    });
    {
      const cardRect = visibleRect(document.querySelector('.aw-sw-entry__card'));
      expect(cardRect).not.toBeNull();
      if (!cardRect) throw new Error('missing cardRect');
      expect(cardRect.bottom).toBeLessThanOrEqual(390);
    }

    // Click Enter shared world -> verifies exact ring, sector, coords, look, and t preserved.
    const joinBtn = document.querySelector<HTMLButtonElement>('.aw-sw-entry__join');
    if (!joinBtn) throw new Error('missing joinBtn');
    joinBtn.click();
    expect(navigated).toHaveLength(1);
    const navUrl = navigated[0];
    if (!navUrl) throw new Error('missing navigated url');
    const parsedShared = parseAddress(navUrl);
    expect('error' in parsedShared).toBe(false);
    const curView = app.readCurrentView?.();
    if (!curView) throw new Error('missing curView');
    const expectedFromView = addressFromView(appSpec, app.address, {
      pos: curView.pos,
      look: [curView.look[0], curView.look[1]],
      timeS: curView.timeS,
    });
    if (!('error' in parsedShared)) {
      expect(parsedShared.shared).toBe(true);
      expect(parsedShared.ring).toBe('amber-hollow');
      expect(parsedShared.sector).toBe(sector);
      expect(parsedShared.x).toBeCloseTo(expectedFromView.x ?? 0, 2);
      expect(parsedShared.y).toBeCloseTo(expectedFromView.y ?? 0, 2);
      // A shared world has one sky, so the time of day does not come along.
      expect(parsedShared.t).toBeUndefined();
      expect(parsedShared.look?.[0]).toBeCloseTo(145, 0);
      expect(parsedShared.look?.[1]).toBeCloseTo(10, 0);
    }

    // Clean View suppresses entry pill without !important.
    document.body.classList.add('aw-clean');
    expect(visibleRect(pill)).toBeNull();
    document.body.classList.remove('aw-clean');
    expect(visibleRect(pill)).not.toBeNull();

    // Escape closes card and returns focus to pill.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }));
    expect(pill.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(pill);

    // 1-click Back to solo on /w/
    ctrl.stop();
    const { app: sharedApp, sector: sharedSector } = makeBrowserApp({
      ring: 'amber-hollow',
      shared: true,
      ts0: 22,
      s: 8.5,
      u: -14.25,
      t: 0.625,
      yawDeg: 145,
      pitchDeg: 10,
    });
    const soloNav: string[] = [];
    const sharedCtrl = attachSharedWorldEntry(sharedApp, {
      pathname: '/w/amber-hollow',
      fetchFn: fetchSpy as unknown as typeof fetch,
      navigate: (u) => soloNav.push(u),
    });
    cleanups.push(() => sharedCtrl.stop());

    const backBtn = document.querySelector<HTMLButtonElement>('.aw-sw-entry__pill');
    if (!backBtn) throw new Error('missing backBtn');
    expect(backBtn.textContent).toBe('Back to solo');

    // Verify /w/ Back-to-solo pill yields cleanly below visible .aw-live-presence & .aw-sd-host on 1440x900 and 844x390 phone landscape.
    const livePresence = document.createElement('div');
    livePresence.className = 'aw-live-presence';
    livePresence.style.cssText =
      'position:fixed;top:64px;left:50%;transform:translateX(-50%);width:220px;height:36px;';
    document.body.appendChild(livePresence);
    cleanups.push(() => livePresence.remove());

    for (const [w, h] of [
      [1440, 900],
      [844, 390],
    ] as const) {
      await page.viewport(w, h);
      await new Promise((r) => setTimeout(r, 20));
      const backRect = visibleRect(backBtn);
      const lpRect = visibleRect(livePresence);
      if (!backRect || !lpRect) throw new Error('missing /w/ pill rect');
      expect(rectsOverlap(backRect, lpRect), `/w/ overlap with live-presence at ${w}x${h}`).toBe(
        false,
      );
      expect(backRect.bottom).toBeLessThanOrEqual(h);
    }

    backBtn.click();
    expect(soloNav).toHaveLength(1);
    const soloUrl = soloNav[0];
    if (!soloUrl) throw new Error('missing soloUrl');
    const parsedSolo = parseAddress(soloUrl);
    expect('error' in parsedSolo).toBe(false);
    if (!('error' in parsedSolo)) {
      expect(parsedSolo.shared).toBeUndefined();
      expect(parsedSolo.ring).toBe('amber-hollow');
      expect(parsedSolo.sector).toBe(sharedSector);
      expect(parsedSolo.t).toBeCloseTo(0.625, 2);
    }
  });
});
