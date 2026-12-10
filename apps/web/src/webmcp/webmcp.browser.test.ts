// Real Chromium browser test for WebMCP v2 (`?flags=webmcp`).
// Verifies Pause / Take Over pill WCAG 2.2 AA contrast (>= 4.5:1), zero-overlap geometry,
// live 9-tool registration, O'Neill Option B observe_surroundings + plan_route, and stop() cleanup.
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import { attachWebMcp } from './boot.ts';
import { WEBMCP_WEATHER_EVENT } from './telemetry.ts';
import type {
  ModelContextLike,
  WebMcpCompareGeneratorsResponse,
  WebMcpEnvironmentTelemetryResponse,
  WebMcpExpeditionBriefResponse,
  WebMcpLandmarkVistaResponse,
  WebMcpObserveSurroundingsResponse,
  WebMcpOrbitalLaunchResponse,
  WebMcpPlanRouteResponse,
  WebMcpPreviewWorldGeneratorResponse,
  WebMcpScenicCircuitResponse,
  WebMcpSessionCapabilitiesResponse,
  WebMcpTerrainProfileResponse,
  WebMcpToolDefinition,
  WebMcpTransitAndCavesResponse,
  WebMcpWorldGeneratorsResponse,
} from './types.ts';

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

function compositeOverWhite([r, g, b, a]: [number, number, number, number]): [
  number,
  number,
  number,
] {
  return [r * a + 255 * (1 - a), g * a + 255 * (1 - a), b * a + 255 * (1 - a)];
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const bg = compositeOverWhite(parseRgba(bgCss));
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

describe('webmcp v2 (Chromium)', () => {
  it('mounts WCAG AA pill, registers 21 tools, and runs v2–v10 habitat + catalog + route + vista + orbital + transit/caves + capabilities tools cleanly at 1440x900', async () => {
    await page.viewport(1440, 900);
    const spec = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const registered: WebMcpToolDefinition[] = [];
    const unregistered: string[] = [];
    const modelContext: ModelContextLike = {
      registerTool(tool) {
        registered.push(tool);
      },
      unregisterTool(name) {
        unregistered.push(name);
      },
    };
    const app = {
      spec,
      address: { ring: 'island-three-banded', overrides: {}, flags: ['webmcp'] },
      flags: ['webmcp'],
      readLiveView: () => ({
        tick: 42,
        pos: { ts0: 0, s: 3_000, u: 0, h: 10 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 3_000, u: 0, h: 10 },
        look: [0, 0] as const,
        timeS: 43_200,
        mode: 'walk' as const,
      }),
    } as unknown as App;

    let clockMs = 1_000;
    const mockFetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        status: 'ok',
        env: 'prod',
        isolation: 'prod',
        commit: 'ecdebb60b86525779050b9d293c031ca3094b61f',
        shortCommit: 'ecdebb60',
        commitUrl:
          'https://github.com/PaulKinlan/ring-world/commit/ecdebb60b86525779050b9d293c031ca3094b61f',
        branch: 'main',
        builtAt: '2026-12-10T04:42:00Z',
      }),
    })) as unknown as typeof fetch;
    const ctrl = attachWebMcp(app, { modelContext, fetchFn: mockFetch, now: () => clockMs });

    try {
      expect(ctrl.tools.length).toBe(21);
      expect(registered.length).toBe(21);

      const pill = document.querySelector('.aw-webmcp-pill') as HTMLElement | null;
      expect(pill).not.toBeNull();
      const cs = getComputedStyle(pill as HTMLElement);
      expect(contrastRatio(cs.color, cs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      expect(cs.top).toBe('60px');

      // Yields below `.aw-oneill-pill` and `.aw-first-light` (`60px -> 108px -> 60px`)
      const oneillStub = document.createElement('div');
      oneillStub.className = 'aw-oneill-pill';
      document.body.appendChild(oneillStub);
      expect(getComputedStyle(pill as HTMLElement).top).toBe('108px');
      oneillStub.hidden = true;
      expect(getComputedStyle(pill as HTMLElement).top).toBe('60px');
      oneillStub.remove();

      const firstLightStub = document.createElement('div');
      firstLightStub.className = 'aw-first-light';
      document.body.appendChild(firstLightStub);
      expect(getComputedStyle(pill as HTMLElement).top).toBe('108px');
      firstLightStub.remove();
      expect(getComputedStyle(pill as HTMLElement).top).toBe('60px');

      const obsRes = await ctrl.invoke('arcward_observe_surroundings');
      expect(obsRes.isError).toBeUndefined();
      const surr = obsRes.structuredContent as WebMcpObserveSurroundingsResponse;
      expect(surr.habitat.isCylinder).toBe(true);
      expect(surr.habitat.bands).toBe(6);

      clockMs += 600;
      const catRes = await ctrl.invoke('arcward_list_world_generators');
      expect(catRes.isError).toBeUndefined();
      const cat = catRes.structuredContent as WebMcpWorldGeneratorsResponse;
      expect(cat.presets.length).toBe(4);

      clockMs += 600;
      const routeRes = await ctrl.invoke('arcward_plan_route', {
        bearingDeg: 0,
        distM: 2_000,
        steps: 8,
      });
      expect(routeRes.isError).toBeUndefined();
      const route = routeRes.structuredContent as WebMcpPlanRouteResponse;
      expect(route.warnings.some((w) => w.code === 'window_strip')).toBe(true);
      expect(route.recommendedMode).toBe('fly');
      expect(route.minHeightM).toBeLessThanOrEqual(route.maxHeightM);

      window.dispatchEvent(
        new CustomEvent(WEBMCP_WEATHER_EVENT, {
          detail: {
            ringKey: 'island-three-banded',
            precipKind: 'rain',
            precipRate: 0.45,
            windSpeedMps: 16,
            stormCellDistM: 12_000,
          },
        }),
      );
      clockMs += 600;
      const telRes = await ctrl.invoke('arcward_get_environment_telemetry');
      expect(telRes.isError).toBeUndefined();
      const tel = telRes.structuredContent as WebMcpEnvironmentTelemetryResponse;
      expect(tel.habitat.isCylinder).toBe(true);
      expect(tel.weather?.severity).toBe('watch');

      clockMs += 600;
      const prevRes = await ctrl.invoke('arcward_preview_world_generator', {
        generator: 'oneill-banded-v1',
        ends: 'caps',
      });
      expect(prevRes.isError).toBeUndefined();
      const prev = prevRes.structuredContent as WebMcpPreviewWorldGeneratorResponse;
      expect(prev.launchUrl).toContain('oneill-cylinder');

      clockMs += 600;
      const cmpRes = await ctrl.invoke('arcward_compare_generators', {
        generators: ['oneill-banded-v1', 'alpine-fjord-v1'],
        ends: 'caps',
        bands: 6,
      });
      expect(cmpRes.isError).toBeUndefined();
      const cmp = cmpRes.structuredContent as WebMcpCompareGeneratorsResponse;
      expect(cmp.count).toBe(2);
      expect(cmp.comparisons.every((c) => c.optionBSafe)).toBe(true);

      clockMs += 600;
      const briefRes = await ctrl.invoke('arcward_get_expedition_brief');
      expect(briefRes.isError).toBeUndefined();
      const brief = briefRes.structuredContent as WebMcpExpeditionBriefResponse;
      expect(brief.habitatClass).toBe('Island Three');
      expect(brief.landStripCount).toBe(3);
      expect(brief.briefMarkdown).toContain('Land Strip 1/3');

      clockMs += 600;
      const circuitRes = await ctrl.invoke('arcward_plan_scenic_circuit', {
        stops: 4,
        mode: 'soar',
        loop: true,
        startNow: false,
      });
      expect(circuitRes.isError).toBeUndefined();
      const circuit = circuitRes.structuredContent as WebMcpScenicCircuitResponse;
      expect(circuit.waypoints).toHaveLength(4);
      expect(circuit.optionBSafe).toBe(true);
      expect(circuit.waypoints.every((w) => w.stripKind === 'land')).toBe(true);

      clockMs += 600;
      const vistaRes = await ctrl.invoke('arcward_find_landmark_vista', {
        feature: 'option-b-seam',
        count: 3,
      });
      expect(vistaRes.isError).toBeUndefined();
      const vista = vistaRes.structuredContent as WebMcpLandmarkVistaResponse;
      expect(vista.vistas).toHaveLength(3);
      expect(vista.optionBSafe).toBe(true);
      expect(vista.registeredGeneratorsCount).toBeGreaterThanOrEqual(20);
      expect(vista.vistas.every((v) => v.stripKind === 'land')).toBe(true);

      clockMs += 600;
      const profRes = await ctrl.invoke('arcward_get_terrain_profile');
      expect(profRes.isError).toBeUndefined();
      const prof = profRes.structuredContent as WebMcpTerrainProfileResponse;
      expect(prof.habitatClass).toBe('Island Three');
      expect(prof.crossSection).toHaveLength(12);
      expect(prof.optionBStrips.landStrips).toBe(3);
      expect(prof.recommendedRenderFlags).toContain('oneill-mirror-glint');

      clockMs += 600;
      const launchRes = await ctrl.invoke('arcward_plan_orbital_launch', {
        targetRingKey: 'amber-hollow',
      });
      expect(launchRes.isError).toBeUndefined();
      const launch = launchRes.structuredContent as WebMcpOrbitalLaunchResponse;
      expect(launch.isCylinder).toBe(true);
      expect(launch.port.dockingType).toBe('axial-endcap-hub');
      expect(launch.optionBSafe).toBe(true);
      expect(launch.solarMirrors.mirrorCount).toBe(3);

      clockMs += 600;
      const tcRes = await ctrl.invoke('arcward_get_transit_and_caves', { radiusM: 30_000 });
      expect(tcRes.isError).toBeUndefined();
      const tc = tcRes.structuredContent as WebMcpTransitAndCavesResponse;
      expect(tc.optionBSafe).toBe(true);
      expect(tc.registeredGeneratorsCount).toBeGreaterThanOrEqual(26);
      expect(tc.transitSummary.rowCount).toBeGreaterThan(0);

      // v10 `arcward_get_session_capabilities` inspects live bare-/ launchers, `.aw-p-share > .aw-share-bar` Photo & Live buttons, 26/26 generators, Option B, and /health.
      const apLauncher = document.createElement('button');
      apLauncher.setAttribute('data-aw-launcher', 'flight-autopilot');
      apLauncher.setAttribute('aria-pressed', 'true');
      document.body.appendChild(apLauncher);
      const sharePanel = document.createElement('section');
      sharePanel.className = 'aw-panel aw-p-share';
      const shareBar = document.createElement('div');
      shareBar.className = 'aw-share-bar';
      const photoBtn = document.createElement('button');
      photoBtn.className = 'aw-share-btn aw-share-photo';
      const liveBtn = document.createElement('button');
      liveBtn.className = 'aw-share-btn aw-share-live';
      liveBtn.setAttribute('aria-pressed', 'true');
      shareBar.appendChild(photoBtn);
      shareBar.appendChild(liveBtn);
      sharePanel.appendChild(shareBar);
      document.body.appendChild(sharePanel);

      try {
        clockMs += 600;
        const capRes = await ctrl.invoke('arcward_get_session_capabilities', {
          includeHealth: true,
        });
        expect(capRes.isError).toBeUndefined();
        const cap = capRes.structuredContent as WebMcpSessionCapabilitiesResponse;
        expect(cap.worldgen.registeredGeneratorsCount).toBeGreaterThanOrEqual(26);
        expect(cap.worldgen.allRegisteredCurated).toBe(true);
        expect(cap.optionB.isOptionB).toBe(true);
        expect(cap.optionB.landStripCount).toBe(3);
        expect(cap.traversal.autopilotActive).toBe(true);
        expect(cap.share.barMounted).toBe(true);
        expect(cap.share.screenshotControlMounted).toBe(true);
        expect(cap.share.liveLocationControlMounted).toBe(true);
        expect(cap.share.liveActive).toBe(true);
        expect(cap.hostedHealth.available).toBe(true);
        expect(cap.hostedHealth.health?.shortCommit).toBe('ecdebb60');
      } finally {
        apLauncher.remove();
        sharePanel.remove();
      }
    } finally {
      ctrl.stop();
    }

    expect(unregistered.length).toBe(21);
    expect(document.querySelector('.aw-webmcp-pill')).toBeNull();
  });
});
