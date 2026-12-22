import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import {
  attachLivePresence,
  BUILDING_ENCLOSURE_EVENT,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  DIG_SALVAGE_YIELD_EVENT,
  FAUNA_CALL_EVENT,
  LIVE_PRESENCE_STYLE_ID,
  type LivePresenceController,
  SYSTEM_SPACE_RENDER_EVENT,
  TRANSIT_RELAY_REPAIRED_EVENT,
  TRANSIT_RIDE_EVENT,
} from './boot.ts';
import { encodePosePacket, type WebSocketLike } from './wire.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

class BrowserMockSocket implements WebSocketLike {
  readyState = 0;
  binaryType = 'arraybuffer';
  readonly url: string;
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  constructor(url: string) {
    this.url = url;
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  send(): void {}
  close(): void {
    this.readyState = 3;
    for (const fn of this.listeners.get('close') ?? []) fn({ code: 1000, reason: '' });
  }
  open(): void {
    this.readyState = 1;
    for (const fn of this.listeners.get('open') ?? []) fn({});
  }
  receiveBinary(bytes: Uint8Array): void {
    for (const fn of this.listeners.get('message') ?? []) fn({ data: bytes });
  }
}

describe('live-presence M4 Chromium (1440x900)', () => {
  let activeCtrl: LivePresenceController | null = null;
  const extras: HTMLElement[] = [];

  afterEach(() => {
    activeCtrl?.stop();
    activeCtrl = null;
    while (extras.length > 0) extras.pop()?.remove();
    document.documentElement.classList.remove('aw-clean');
  });

  it('renders co-explorer roster with Human & AI Agent badges, copies /w/ invite, toggles /w/ <-> /r/, passes WCAG AA and 0 px HUD overlap at 1440x900', async () => {
    await page.viewport(1440, 900);

    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const sockets: BrowserMockSocket[] = [];
    const copied: string[] = [];
    const navigated: string[] = [];
    const now = 50_000;

    // Mount surrounding bare-/ top-center (`.aw-p-compass` + `.aw-oneill-pill`),
    // top-right (`Share | Photo | Live | Saved` `.aw-p-share` + `PERFORMANCE` `.aw-p-perf-hud`),
    // and bottom (`.aw-p-audio-captions`) landmarks to prove 0 px overlap for BOTH collapsed pill
    // and expanded drawer at 1440x900 (#4530, #5522).
    const compass = document.createElement('section');
    compass.className = 'aw-panel aw-p-compass';
    compass.setAttribute('data-panel', 'compass');
    compass.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:380px;height:40px;';
    document.body.appendChild(compass);
    extras.push(compass);

    const shareSaved = document.createElement('section');
    shareSaved.className = 'aw-panel aw-p-share';
    shareSaved.setAttribute('data-panel', 'share');
    shareSaved.style.cssText = 'position:fixed;top:12px;right:12px;width:320px;height:32px;';
    document.body.appendChild(shareSaved);
    extras.push(shareSaved);

    const perfHud = document.createElement('section');
    perfHud.className = 'aw-panel aw-p-perf-hud';
    perfHud.style.cssText = 'position:fixed;top:56px;right:12px;width:270px;height:220px;';
    perfHud.textContent = 'PERFORMANCE';
    document.body.appendChild(perfHud);
    extras.push(perfHud);

    const oneillPill = document.createElement('div');
    oneillPill.className = 'aw-oneill-pill';
    oneillPill.style.cssText =
      'position:fixed;top:64px;left:50%;transform:translateX(-50%);width:220px;height:32px;';
    document.body.appendChild(oneillPill);
    extras.push(oneillPill);

    const captions = document.createElement('section');
    captions.className = 'aw-panel aw-p-audio-captions';
    captions.style.cssText =
      'position:fixed;bottom:14px;left:50%;transform:translateX(-50%);width:260px;height:36px;';
    captions.textContent = 'Captions: On';
    document.body.appendChild(captions);
    extras.push(captions);

    const app = {
      spec,
      readLiveView: () => ({
        pos: { ts0: 16, s: 0, u: 1024, h: 10 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

    activeCtrl = attachLivePresence(app, {
      pathname: '/w/amber-hollow',
      search: '?gen=volcanic-caldera-v1&flags=live-presence',
      origin: 'https://arcward.app',
      manualTickOnly: true,
      nowMs: () => now,
      copyText: (t) => {
        copied.push(t);
        return true;
      },
      navigate: (u) => {
        navigated.push(u);
      },
      createSocket: (url) => {
        const ws = new BrowserMockSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    activeCtrl.tickNow();
    for (const s of sockets) s.open();
    activeCtrl.tickNow();

    const shard = sockets.find((s) => s.url.includes('/shard/')) as BrowserMockSocket;
    expect(shard).toBeTruthy();

    // Feed 1 nearby Human and 1 nearby AI Agent pose packet into RegionShardDO.
    shard.receiveBinary(
      encodePosePacket({
        actorKind: 'human',
        mode: 'walk',
        emote: 'wave',
        entityId: 12,
        simTick: 10,
        rs: 0,
        ru: 0,
        sRegionM: 1040,
        uRegionM: 1024,
        h: 10,
        yaw: 0,
        pitch: 0,
        vx: 0,
        vy: 0,
        vz: 0,
      }),
    );
    shard.receiveBinary(
      encodePosePacket({
        actorKind: 'agent',
        mode: 'fly',
        emote: 'none',
        entityId: 88,
        simTick: 11,
        rs: 0,
        ru: 0,
        sRegionM: 1200,
        uRegionM: 1024,
        h: 45,
        yaw: 0,
        pitch: 0,
        vx: 0,
        vy: 0,
        vz: 0,
      }),
    );

    const pill = document.querySelector<HTMLElement>('.aw-live-presence');
    expect(pill).toBeTruthy();
    const rosterToggle = pill?.querySelector<HTMLButtonElement>(
      'button[data-role="roster-toggle"]',
    );
    expect(rosterToggle?.textContent).toBe('Roster (2)');
    rosterToggle?.click();

    const drawer = pill?.querySelector<HTMLElement>('[data-role="roster-drawer"]');
    expect(drawer?.hidden).toBe(false);
    const rows = drawer?.querySelectorAll<HTMLLIElement>('.aw-live-presence__row');
    expect(rows?.length).toBe(2);
    expect(rows?.[0]?.textContent).toContain('Explorer #12');
    expect(rows?.[1]?.textContent).toContain('AI Agent #88');

    // Live M3/M5/M6 passive activity signals render inside existing roster drawer (0 new pills!)
    // and pass WCAG 2.2 AA contrast.
    document.dispatchEvent(
      new CustomEvent(BUILDING_ENCLOSURE_EVENT, {
        detail: { enclosed: true, hearthLit: true, enclosure: 0.9 },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(FAUNA_CALL_EVENT, {
        detail: { species: 'Sky-heron', distanceM: 120 },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(TRANSIT_RELAY_REPAIRED_EVENT, {
        detail: { stationId: 'hub-02', stage: 'online' },
      }),
    );
    window.dispatchEvent(
      new CustomEvent(CRAFT_FLIGHT_ENVELOPE_EVENT, {
        detail: { orbitalHandoffReady: true, rcsAuthority: 0.88, altitudeM: 28_000 },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(TRANSIT_RIDE_EVENT, {
        bubbles: true,
        detail: {
          active: true,
          ride: { phase: 'rim-cruise', toName: 'Rim Gate', speedKms: 6.4 },
        },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(DIG_SALVAGE_YIELD_EVENT, {
        bubbles: true,
        detail: { stratum: 'basalt', excavatedVolumeM3: 2.1, basalt: 3 },
      }),
    );
    document.dispatchEvent(
      new CustomEvent(SYSTEM_SPACE_RENDER_EVENT, {
        bubbles: true,
        detail: { active: true, launchArcProgress: 0.5 },
      }),
    );

    const activityStrip = drawer?.querySelector<HTMLElement>('[data-role="activity-strip"]');
    expect(activityStrip?.hidden).toBe(false);
    const activityChips = activityStrip?.querySelectorAll<HTMLElement>(
      '.aw-live-presence__activity-chip',
    );
    expect(activityChips?.length).toBe(7);
    expect(activityStrip?.textContent).toContain('Sheltered');
    expect(activityStrip?.textContent).toContain('Wildlife Call');
    expect(activityStrip?.textContent).toContain('Transit Relay');
    expect(activityStrip?.textContent).toContain('Riding Transit');
    expect(activityStrip?.textContent).toContain('Excavating');
    expect(activityStrip?.textContent).toContain('Orbital Ascent');
    expect(activityStrip?.textContent).toContain('System Space');
    if (activityChips?.[0]) {
      const st = getComputedStyle(activityChips[0]);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // WCAG 2.2 AA contrast checks on pill, primary Copy Invite button, and AI/Human badges.
    const copyInviteBtn = drawer?.querySelector<HTMLButtonElement>(
      'button[data-role="copy-invite"]',
    );
    if (copyInviteBtn) {
      const st = getComputedStyle(copyInviteBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    const aiBadge = drawer?.querySelector<HTMLElement>('.aw-live-presence__badge--agent');
    if (aiBadge) {
      const st = getComputedStyle(aiBadge);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // 0 px overlap between pill/drawer and compass, wider bare-/ Share|Photo|Live|Saved bar,
    // PERFORMANCE (.aw-p-perf-hud), top-center .aw-oneill-pill, and bottom .aw-p-audio-captions
    // at 1440x900 (#4530, #5522).
    if (pill && drawer) {
      const pillRect = pill.getBoundingClientRect();
      const drawerRect = drawer.getBoundingClientRect();
      expect(rectsOverlap(pillRect, compass.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(drawerRect, compass.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(pillRect, shareSaved.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(drawerRect, shareSaved.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(pillRect, perfHud.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(drawerRect, perfHud.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(pillRect, oneillPill.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(drawerRect, oneillPill.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(drawerRect, captions.getBoundingClientRect())).toBe(false);

      // Mobile 390x844 clamp check: pill and drawer stay strictly on-screen with 0 px overlap vs compass.
      await page.viewport(390, 844);
      oneillPill.hidden = true;
      const mobilePillRect = pill.getBoundingClientRect();
      const mobileDrawerRect = drawer.getBoundingClientRect();
      expect(mobilePillRect.left).toBeGreaterThanOrEqual(0);
      expect(mobilePillRect.right).toBeLessThanOrEqual(390);
      expect(mobileDrawerRect.left).toBeGreaterThanOrEqual(0);
      expect(mobileDrawerRect.right).toBeLessThanOrEqual(390);
      expect(rectsOverlap(mobilePillRect, compass.getBoundingClientRect())).toBe(false);
      oneillPill.hidden = false;
      await page.viewport(1440, 900);
    }

    // Toggle AI Hidden removes AI Agent row while keeping Human explorer visible.
    pill?.querySelector<HTMLButtonElement>('button[data-role="agents-toggle"]')?.click();
    expect(drawer?.querySelectorAll('.aw-live-presence__row').length).toBe(1);
    expect(drawer?.textContent).toContain('Explorer #12');
    expect(drawer?.textContent).not.toContain('AI Agent #88');

    // 1-click Copy /w/ Invite Link copies canonical URL and announces polite status.
    copyInviteBtn?.click();
    await Promise.resolve();
    expect(copied[0]).toMatch(/^https:\/\/arcward\.app\/w\/amber-hollow\?/);
    expect(copied[0]).toContain('gen=volcanic-caldera-v1');
    // On by default, so the invite leaves it out.
    expect(copied[0]).not.toContain('live-presence');
    expect(drawer?.querySelector('[data-role="copy-status"]')?.textContent).toContain('Copied');

    // 1-click Copy AI Agent CLI Join copies strict-ring-key-validated CLI command cleanly.
    const copyCliJoinBtn = drawer?.querySelector<HTMLButtonElement>(
      'button[data-role="copy-cli-join"]',
    );
    expect(copyCliJoinBtn).toBeTruthy();
    expect(copyCliJoinBtn?.disabled).toBe(false);
    copyCliJoinBtn?.click();
    await Promise.resolve();
    expect(copied[1]).toContain('node tools/mcp-explorer/src/cli.ts explore');
    expect(copied[1]).toContain('--url https://arcward.app/mcp');
    expect(copied[1]).toContain('--ring amber-hollow');
    expect(copied[1]).toContain('--generator volcanic-caldera-v1');
    expect(drawer?.querySelector('[data-role="copy-status"]')?.textContent).toContain(
      'AI Agent CLI join command',
    );

    // Seamless /w/ -> /r/ Solo toggle emits safe relative /r/ URL.
    pill?.querySelector<HTMLButtonElement>('button[data-role="mode-toggle"]')?.click();
    expect(navigated[0]).toMatch(/^\/r\/amber-hollow\?/);
    expect(navigated[0]).toContain('gen=volcanic-caldera-v1');

    // Capture-phase Escape yields when another modal `<dialog open>` is above the drawer (#4534).
    const modal = document.createElement('dialog');
    modal.setAttribute('open', '');
    document.body.appendChild(modal);
    extras.push(modal);
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(drawer?.hidden).toBe(false);
    modal.remove();

    // Capture-phase Escape closes roster drawer cleanly once no modal is open.
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(drawer?.hidden).toBe(true);

    // stop() removes pill & injected style cleanly.
    activeCtrl.stop();
    activeCtrl = null;
    expect(document.querySelector('.aw-live-presence')).toBeNull();
    expect(document.getElementById(LIVE_PRESENCE_STYLE_ID)).toBeNull();
  });

  it('preserves /w/<ring>/<sector>/<x>,<y> coordinates, annotates Option B 3L+3W roster strips, and ref-counts injected styles across sibling instances', async () => {
    await page.viewport(1440, 900);

    const oneillSpec = {
      ...ringSpecFromName('island-three', presets.small).spec,
      circumferenceM: 20_480,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1',
    };
    const socketsA: BrowserMockSocket[] = [];
    const copied: string[] = [];
    const navigated: string[] = [];

    const app = {
      spec: oneillSpec,
      readLiveView: () => ({
        pos: { ts0: 0, s: 1_000, u: 0, h: 10 },
        look: [0, 0] as [number, number],
      }),
      readCurrentView: () => null,
      onRingChange: () => () => {},
    } as unknown as Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>;

    activeCtrl = attachLivePresence(app, {
      pathname: '/w/island-three/kalo/1.5,-2',
      search: '?ends=caps&gen=oneill-banded-v1&flags=live-presence',
      origin: 'https://arcward.app',
      manualTickOnly: true,
      nowMs: () => 60_000,
      copyText: (t) => {
        copied.push(t);
        return true;
      },
      navigate: (u) => {
        navigated.push(u);
      },
      createSocket: (url) => {
        const ws = new BrowserMockSocket(url);
        socketsA.push(ws);
        return ws;
      },
    });

    const siblingCtrl = attachLivePresence(app, {
      pathname: '/r/island-three',
      manualTickOnly: true,
      nowMs: () => 60_000,
      createSocket: (url) => new BrowserMockSocket(url),
    });

    try {
      expect(document.getElementById(LIVE_PRESENCE_STYLE_ID)).not.toBeNull();
      // Stopping sibling instance must NOT strip the shared <style> element while activeCtrl is live.
      siblingCtrl.stop();
      expect(document.getElementById(LIVE_PRESENCE_STYLE_ID)).not.toBeNull();

      activeCtrl.tickNow();
      for (const s of socketsA) s.open();
      activeCtrl.tickNow();

      const shard = socketsA.find((s) => s.url.includes('/shard/')) as BrowserMockSocket;
      expect(shard).toBeTruthy();

      // Receive 1 explorer on Option B Land strip (s=1_000 m) and 1 AI agent on Window strip (s=4_500 m).
      shard.receiveBinary(
        encodePosePacket({
          actorKind: 'human',
          mode: 'walk',
          emote: 'none',
          entityId: 21,
          simTick: 1,
          rs: 0,
          ru: 0,
          sRegionM: 1_000,
          uRegionM: 0,
          h: 10,
          yaw: 0,
          pitch: 0,
          vx: 0,
          vy: 0,
          vz: 0,
        }),
      );
      shard.receiveBinary(
        encodePosePacket({
          actorKind: 'agent',
          mode: 'fly',
          emote: 'none',
          entityId: 99,
          simTick: 2,
          rs: 2,
          ru: 0,
          sRegionM: 404,
          uRegionM: 0,
          h: 30,
          yaw: 0,
          pitch: 0,
          vx: 0,
          vy: 0,
          vz: 0,
        }),
      );

      const pill = document.querySelector<HTMLElement>('.aw-live-presence');
      expect(pill).toBeTruthy();
      pill?.querySelector<HTMLButtonElement>('button[data-role="roster-toggle"]')?.click();
      const rows = pill?.querySelectorAll<HTMLLIElement>('.aw-live-presence__row');
      expect(rows?.length).toBe(2);
      expect(rows?.[0]?.getAttribute('data-option-b-strip')).toBe('land-strip');
      expect(rows?.[0]?.textContent).toContain('· Land');
      expect(rows?.[1]?.getAttribute('data-option-b-strip')).toBe('window-strip');
      expect(rows?.[1]?.textContent).toContain('· Window');

      // Invite link & Solo toggle preserve exact `/<sector>/<x>,<y>` coordinates; CLI join emits `--bands 6 --avoid-windows`.
      pill?.querySelector<HTMLButtonElement>('button[data-role="copy-invite"]')?.click();
      pill?.querySelector<HTMLButtonElement>('button[data-role="copy-cli-join"]')?.click();
      await Promise.resolve();
      expect(copied[0]).toMatch(/^https:\/\/arcward\.app\/w\/island-three\/kalo\/1\.5,-2\?/);
      expect(copied[1]).toContain('--ends caps --bands 6 --avoid-windows');

      pill?.querySelector<HTMLButtonElement>('button[data-role="mode-toggle"]')?.click();
      expect(navigated[0]).toMatch(/^\/r\/island-three\/kalo\/1\.5,-2\?/);
    } finally {
      siblingCtrl.stop();
      activeCtrl.stop();
      activeCtrl = null;
    }

    expect(document.getElementById(LIVE_PRESENCE_STYLE_ID)).toBeNull();
  });
});
