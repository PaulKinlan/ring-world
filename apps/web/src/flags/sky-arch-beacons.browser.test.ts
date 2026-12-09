import { emptyViewState, type MainToSim, type RingPos, type SimToMain } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  DEFAULT_FOV_RAD,
  type PresenceFeed,
  type PresenceHeartbeat,
  type PresenceVisibility,
} from '@arcward/sim';
import {
  discoverPanels,
  mountUi,
  SKY_ARCH_BEACONS_EVENT,
  type SkyArchBeaconsPanelDetail,
  type UiApi,
} from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachSkyArchBeacons, type SkyArchBeaconsController } from '../presence/boot.ts';
import { createPresencePrefStore } from '../presence/store.ts';

let activeRoot: HTMLElement | null = null;
let activeUi: { destroy(): void } | null = null;
let activeCtrl: SkyArchBeaconsController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  activeUi?.destroy();
  activeUi = null;
  activeRoot?.remove();
  activeRoot = null;
  document.documentElement.classList.remove('aw-clean');
});

describe('flags/sky-arch-beacons end-to-end (Chromium)', () => {
  it('enforces KeyU guards, privacy mode outbound suppression, overhead-arch card, and Explore-mode jump', () => {
    const spec = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
    const viewListeners = new Set<(m: Extract<SimToMain, { type: 'view' }>) => void>();
    const sent: MainToSim[] = [];
    const publishedOutbound: PresenceHeartbeat[] = [];

    let currentPos: RingPos = { ts0: 0, s: 0, u: 0, h: 2 };
    const sim = {
      on(type: string, cb: (m: never) => void) {
        if (type === 'view') {
          viewListeners.add(cb as (m: Extract<SimToMain, { type: 'view' }>) => void);
          return () =>
            viewListeners.delete(cb as (m: Extract<SimToMain, { type: 'view' }>) => void);
        }
        return () => {};
      },
      send(msg: MainToSim) {
        sent.push(msg);
      },
    } as unknown as NonNullable<App['sim']>;

    const app: Pick<
      App,
      'spec' | 'sim' | 'address' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
    > = {
      spec,
      sim,
      address: { ring: spec.name, overrides: { ringClass: 'small' }, flags: ['sky-arch-beacons'] },
      readLiveView: () => ({ tick: 1, pos: currentPos, look: [0, 0.3] }),
      readCurrentView: () => ({ pos: currentPos, look: [0, 0.3], timeS: 100, mode: 'walk' }),
      onRingChange: () => () => {},
    };

    const root = document.createElement('div');
    root.style.position = 'fixed';
    root.style.inset = '0';
    root.style.width = '1280px';
    root.style.height = '720px';
    document.body.append(root);
    activeRoot = root;

    const api: UiApi = {
      presets: [{ id: 'small', name: 'Small' }],
      initial: {
        ring: {
          name: spec.name,
          ringClass: 'small',
          radiusM: spec.radiusM,
          circumferenceM: spec.circumferenceM,
          widthM: spec.widthM,
          dayLengthS: 1440,
          gravityG: spec.gravityG,
        },
        address: app.address,
        dayFraction: 0.3,
        timeScale: 1,
        mode: 'walk',
        survey: null,
      },
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      readViewSnapshot(out) {
        out.ts0 = 0;
        out.s = 0;
        out.u = 0;
        out.h = 2;
        out.yaw = 0;
        out.pitch = 0.3;
        out.fovRad = 1.2;
        out.tick = 1;
        out.timeS = 100;
        out.mode = 0;
        return true;
      },
    };

    const panel = discoverPanels().find((p) => p.id === 'presence');
    expect(panel).toBeDefined();
    activeUi = mountUi(root, api, { panels: panel ? [panel] : [] });

    // Dormant before flag activates
    expect(root.querySelector<HTMLElement>('.aw-p-presence')?.hidden).toBe(true);

    // Custom test feed verifying stealth outbound suppression
    const listeners = new Set<(hbs: readonly PresenceHeartbeat[]) => void>();
    let vis: PresenceVisibility = 'stealth';
    const remoteHeartbeats: PresenceHeartbeat[] = [
      {
        sector: 'tavu-mirel',
        sNorm: 0.1, // ~36 deg ahead on overhead arch (elev ~18 deg -> directly in view at pitch=0.3)
        uNorm: 0,
        activity: 'rally',
        updatedSimS: 95,
        count: 5,
      },
    ];
    const mockFeed: PresenceFeed = {
      subscribe(cb) {
        listeners.add(cb);
        cb(remoteHeartbeats);
        return () => listeners.delete(cb);
      },
      getVisibility: () => vis,
      setVisibility(next) {
        vis = next;
      },
      publishHeartbeat(hb) {
        if (vis === 'stealth') return false;
        publishedOutbound.push(hb);
        return true;
      },
      dispose() {
        listeners.clear();
      },
    };

    activeCtrl = attachSkyArchBeacons(app, {
      prefStore: createPresencePrefStore({ storage: null }),
      createFeed: () => mockFeed,
    });

    // 1. Stealth by default -> view updates must NOT publish outbound heartbeats
    for (const cb of viewListeners) {
      cb({ v: 1, type: 'view', pos: currentPos, look: [0, 0.3], timeS: 200, mode: 'walk' });
    }
    expect(publishedOutbound).toHaveLength(0);

    // 2. Overhead arch beacon renders and opens card with Jump to Sector -> sends teleport + ground hop
    let latestDetail: SkyArchBeaconsPanelDetail | undefined;
    const onPresence = (e: Event) => {
      latestDetail = (e as CustomEvent<SkyArchBeaconsPanelDetail>).detail;
    };
    document.addEventListener(SKY_ARCH_BEACONS_EVENT, onPresence);
    try {
      const beacon = root.querySelector<HTMLButtonElement>(
        '.aw-presence-beacon[data-beacon-id="arch:tavu-mirel"]',
      );
      expect(beacon).not.toBeNull();
      expect(beacon?.hidden).toBe(false);
      beacon?.click();
      const card = root.querySelector<HTMLElement>('.aw-presence-card');
      expect(card?.hidden).toBe(false);
      expect(card?.textContent).toContain('5 explorers · tavu-mirel');
      card?.querySelector<HTMLButtonElement>('button[data-action="jump"]')?.click();
      expect(sent).toHaveLength(2);
      expect(sent[0]?.type).toBe('teleport');
      expect(sent[1]).toEqual({ v: 1, type: 'debugHop', kind: 'ground' });

      // Simulate sim landing at the jumped sector -> boot re-clusters live from overhead arch to local!
      const landedPos = (sent[0] as Extract<MainToSim, { type: 'teleport' }>).pos;
      currentPos = { ...landedPos, h: 42 };
      for (const cb of viewListeners) {
        cb({ v: 1, type: 'view', pos: currentPos, look: [0, 0.3], timeS: 201, mode: 'walk' });
      }
      expect(latestDetail?.beacons?.[0]?.isOverheadArch).toBe(false);
      expect(latestDetail?.beacons?.[0]?.chordDistanceM).toBeLessThan(100);

      // Verify readView bridge uses DEFAULT_FOV_RAD (not 1.2) and returns false once stopped.
      const probe = emptyViewState();
      expect(latestDetail?.readView?.(probe)).toBe(true);
      expect(probe.fovRad).toBeCloseTo(DEFAULT_FOV_RAD, 6);

      // Restore viewer to spawn for remaining assertions.
      currentPos = { ts0: 0, s: 0, u: 0, h: 2 };
      for (const cb of viewListeners) {
        cb({ v: 1, type: 'view', pos: currentPos, look: [0, 0.3], timeS: 202, mode: 'walk' });
      }
    } finally {
      document.removeEventListener(SKY_ARCH_BEACONS_EVENT, onPresence);
    }

    // 3. Opt-in via popover privacy toggle -> Visible on ring triggers outbound heartbeat
    root.querySelector<HTMLButtonElement>('.aw-presence-toggle')?.click();
    root.querySelector<HTMLButtonElement>('button[data-visibility="public"]')?.click();
    expect(vis).toBe('public');
    expect(publishedOutbound).toHaveLength(1);

    // 4. KeyU toggles overlay hidden/shown, and is ignored under Ctrl+U or .aw-clean
    const layer = root.querySelector<HTMLElement>('.aw-presence-layer');
    expect(layer?.hidden).toBe(false);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyU', ctrlKey: true, bubbles: true }),
    );
    expect(layer?.hidden).toBe(false);

    document.documentElement.classList.add('aw-clean');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyU', bubbles: true }));
    expect(layer?.hidden).toBe(false);
    document.documentElement.classList.remove('aw-clean');

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyU', bubbles: true }));
    expect(layer?.hidden).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyU', bubbles: true }));
    expect(layer?.hidden).toBe(false);

    // 5. Late UI mount (after attachSkyArchBeacons already booted) replays state via 'ready' handshake
    activeUi.destroy();
    activeUi = mountUi(root, api, { panels: panel ? [panel] : [] });
    expect(root.querySelector<HTMLElement>('.aw-p-presence')?.hidden).toBe(false);
    expect(
      root.querySelector<HTMLButtonElement>('.aw-presence-beacon[data-beacon-id="arch:tavu-mirel"]')
        ?.hidden,
    ).toBe(false);
  });
});
