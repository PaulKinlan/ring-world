// Deterministic unit & integration tests for `?flags=webmcp` (WebMCP v2).
// Verifies W3C `navigator.modelContext` registration, all 9 perception/catalog/route/navigation/render tools,
// O'Neill cylinder habitat geometry & g(h), rate limits, Human Sovereignty Pause / Take Over, `#5106` DOM hygiene, and zero `/` overhead.
import {
  absS,
  fromAbsS,
  type MainToRender,
  type MainToSim,
  PROTOCOL_VERSION,
  type RenderToMain,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import {
  CYLINDER_LIGHT_SOURCES_FLAG,
  frameDayFractionAt,
  frameTimeForDayFraction,
} from '@arcward/light';
import { buildOneillCylinderRingSpec } from '@arcward/render';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import type { AgentLocalGrid } from '@arcward/sim';
import { lineageKeys, listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import webMcpFlag, { WEBMCP_FLAG } from '../flags/webmcp.ts';
import { WEBMCP_TOOL_NAMES } from '../mcp-connect/model.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { timeForT } from '../world.ts';
import {
  attachWebMcp,
  resolveBrowserModelContext,
  shouldIgnoreWebMcpHotkey,
  WEBMCP_CSS,
} from './boot.ts';
import {
  CURATED_WEBMCP_GENERATOR_PROFILES,
  fetchHostedHealth,
  hasCuratedWebMcpGeneratorProfile,
  inspectWebMcpSessionCapabilities,
  parseHostedHealthResponse,
  resolveWebMcpGeneratorProfile,
} from './capabilities.ts';
import { compareWebMcpGenerators } from './compare-brief.ts';
import {
  classifyWebMcpHabitatStrip,
  resolveWebMcpOptionBBands,
  safeWebMcpAbsS,
} from './habitat.ts';
import {
  buildWebMcpDetailedWorldCatalog,
  normalizeOptionBStrips,
  planWebMcpHabitatNavigation,
} from './navigation-v4.ts';
import {
  buildWebMcpEnvironmentTelemetry,
  createWebMcpLiveActivityTracker,
  parseWebMcpWeatherSnapshot,
  previewWebMcpWorldGenerator,
  WEBMCP_BUILDING_ENCLOSURE_EVENT,
  WEBMCP_CRAFT_ENVELOPE_EVENT,
  WEBMCP_DIG_SALVAGE_EVENT,
  WEBMCP_LIVE_ACTIVITY_EVENTS,
  WEBMCP_SHARED_WORLD_SYNC_EVENT,
  WEBMCP_SYSTEM_SPACE_EVENT,
  WEBMCP_TRANSIT_RIDE_EVENT,
  WEBMCP_WEATHER_EVENT,
} from './telemetry.ts';
import {
  type ModelContextLike,
  WEBMCP_CAPTURE_MIN_INTERVAL_MS,
  WEBMCP_EVENT,
  WEBMCP_OBSERVE_MIN_INTERVAL_MS,
  type WebMcpCapturePayload,
  type WebMcpEnvironmentTelemetryResponse,
  type WebMcpLandmarkVistaResponse,
  type WebMcpLocomotionResponse,
  type WebMcpMoveResponse,
  type WebMcpNavigateHabitatResponse,
  type WebMcpObserveSurroundingsResponse,
  type WebMcpOrbitalLaunchResponse,
  type WebMcpPlanRouteResponse,
  type WebMcpPreviewWorldGeneratorResponse,
  type WebMcpProbeResponse,
  type WebMcpScoutResponse,
  type WebMcpSessionCapabilitiesResponse,
  type WebMcpStatusDetail,
  type WebMcpTerrainProfileResponse,
  type WebMcpToolDefinition,
  type WebMcpTransitAndCavesResponse,
  type WebMcpWorldCatalogResponse,
  type WebMcpWorldGeneratorsResponse,
} from './types.ts';

function makeFakeApp(
  ringName = 'amber-hollow',
  opts: { specOverride?: RingSpec; initialPos?: RingPos; initialTimeS?: number } = {},
) {
  let spec = opts.specOverride ?? ringSpecFromName(ringName, { ringClass: 'tuned' }).spec;
  let activeName = ringName;
  let currentPos: RingPos = opts.initialPos ?? { ts0: 0, s: 12, u: 4, h: 16 };
  let currentTimeS = opts.initialTimeS ?? 43_200;
  let ringListener: ((next: AppRingUpdate) => void) | null = null;
  const simSent: MainToSim[] = [];
  const renderSent: MainToRender[] = [];
  const renderListeners = new Map<string, Set<(msg: RenderToMain) => void>>();

  const app = {
    get spec() {
      return spec;
    },
    get address() {
      return { ring: activeName, overrides: {}, flags: [WEBMCP_FLAG] };
    },
    flags: [WEBMCP_FLAG],
    sim: {
      send(msg: MainToSim) {
        simSent.push(msg);
      },
      on() {
        return () => {};
      },
    },
    render: {
      send(msg: MainToRender) {
        renderSent.push(msg);
        if (msg.type === 'captureFrame') {
          const rgba = new ArrayBuffer(4 * 4 * 4);
          new Uint8Array(rgba).fill(180);
          const reply: RenderToMain = {
            v: PROTOCOL_VERSION,
            type: 'capturedFrame',
            id: msg.id,
            width: 4,
            height: 4,
            rgba,
          };
          for (const fn of renderListeners.get('capturedFrame') ?? []) fn(reply);
        } else if (msg.type === 'probeShaderDebug') {
          const reply: RenderToMain = {
            v: PROTOCOL_VERSION,
            type: 'shaderDebugProbe',
            normX: msg.normX,
            normY: msg.normY,
            depth: 0.25,
            distanceM: 42.5,
            worldPos: [10, 0, 5],
            normal: [0, 0, 1],
          };
          for (const fn of renderListeners.get('shaderDebugProbe') ?? []) fn(reply);
        }
      },
      on(type: string, fn: (msg: RenderToMain) => void) {
        let set = renderListeners.get(type);
        if (!set) {
          set = new Set();
          renderListeners.set(type, set);
        }
        set.add(fn);
        return () => {
          set?.delete(fn);
        };
      },
    },
    readLiveView: () => ({
      tick: 120,
      pos: currentPos,
      look: [0.2, 0] as const,
    }),
    readCurrentView: () => ({
      pos: currentPos,
      look: [0.2, 0] as const,
      timeS: currentTimeS,
      mode: 'walk' as const,
    }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    simSent,
    renderSent,
    setPos(next: RingPos) {
      currentPos = next;
    },
    setTimeS(next: number) {
      currentTimeS = next;
    },
    swapRing(nextName: string, nextSpec?: RingSpec) {
      activeName = nextName;
      spec = nextSpec ?? ringSpecFromName(nextName, { ringClass: 'tuned' }).spec;
      ringListener?.({
        spec,
        address: {
          ring: nextName,
          overrides: {},
          flags: [WEBMCP_FLAG],
        } as unknown as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 10 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: 'tuned',
        toClass: 'tuned',
        keepView: false,
      });
    },
  };
}

function makeStubDom() {
  const events: Array<{ type: string; detail: unknown }> = [];
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  let removed = false;
  let clickHandler: (() => void) | null = null;
  const createdNodes: Array<{
    tag: string;
    className: string;
    textContent: string;
    dataset: Record<string, string>;
    attrs: Record<string, string>;
  }> = [];

  const makeEl = (tag: string) => {
    const node = {
      tag,
      id: '',
      type: '',
      className: '',
      textContent: '',
      dataset: {} as Record<string, string>,
      attrs: {} as Record<string, string>,
      children: [] as unknown[],
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
      },
      appendChild(child: unknown) {
        this.children.push(child);
        return child;
      },
      addEventListener(type: string, fn: () => void) {
        if (tag === 'button' && type === 'click') clickHandler = fn;
      },
      removeEventListener(type: string, fn: () => void) {
        if (tag === 'button' && type === 'click' && clickHandler === fn) clickHandler = null;
      },
      remove() {
        removed = true;
      },
    };
    createdNodes.push(node);
    return node;
  };

  const doc = {
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: { classList: { contains: () => false } },
    activeElement: null as unknown,
    querySelector: () => null,
    getElementById: () => null,
    createElement: (tag: string) => makeEl(tag),
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      events.push({ type: ev.type, detail: ev.detail });
      return true;
    },
  };

  const win = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...over,
      };
      for (const fn of winListeners.get('keydown') ?? []) fn(ev);
    },
    dispatchWindowEvent(type: string, detail?: unknown) {
      for (const fn of winListeners.get(type) ?? []) fn({ type, detail });
    },
    listenerCount(type: string) {
      return winListeners.get(type)?.size ?? 0;
    },
  };

  return {
    doc,
    win,
    events,
    createdNodes,
    clickPillButton() {
      clickHandler?.();
    },
    get isRemoved() {
      return removed;
    },
  };
}

describe('webmcp (?flags=webmcp, Lens 4 Phase 1B)', () => {
  it('stays strictly opt-in off bare `/` defaults with zero pre-boot configure() work', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(WEBMCP_FLAG);
    expect(webMcpFlag.name).toBe(WEBMCP_FLAG);
    expect(webMcpFlag.configure).toBeUndefined();
    expect(allFlags().some((f) => f.name === WEBMCP_FLAG)).toBe(true);
  });

  it('registers all 21 tools with navigator.modelContext, executes perception/grid/scout/move/locomotion/capture/probe/catalog/route, and tears down cleanly', async () => {
    const { app, simSent, renderSent, swapRing } = makeFakeApp('amber-hollow');
    const dom = makeStubDom();
    const registered = new Map<string, WebMcpToolDefinition>();
    const unregistered: string[] = [];
    const signals: AbortSignal[] = [];

    const modelContext: ModelContextLike = {
      registerTool(tool, opts) {
        registered.set(tool.name, tool);
        if (opts?.signal) signals.push(opts.signal);
      },
      unregisterTool(name) {
        unregistered.push(name);
        registered.delete(name);
      },
    };

    let clockMs = 10_000;
    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      modelContext,
      now: () => clockMs,
      encodeCapture: async () => ({
        mimeType: 'image/webp',
        dataUrl: 'data:image/webp;base64,AAAA',
      }),
    });

    expect(ctrl.registeredWithBrowser).toBe(true);
    expect(ctrl.tools.length).toBe(21);
    expect([...registered.keys()]).toEqual(WEBMCP_TOOL_NAMES);
    expect(registered.has('arcward_get_world_catalog')).toBe(true);
    expect(registered.has('arcward_world_catalog')).toBe(false);
    expect(registered.get('arcward_scout_for')).toMatchObject({
      title: 'Scout Nearby Destinations',
      annotations: { readOnlyHint: true, idempotentHint: true },
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['goal'],
        properties: {
          goal: {
            type: 'string',
            enum: ['overlook', 'waterfall', 'ruin', 'transit', 'rim_cascade', 'nearest_explorer'],
          },
        },
      },
    });
    expect(registered.get('arcward_move_to')?.annotations).toEqual({ readOnlyHint: false });
    const webmcpStyle = dom.createdNodes.find((n) => n.tag === 'style');
    expect(webmcpStyle?.textContent).toContain('top: 60px;');
    expect(webmcpStyle?.textContent).toContain('left: 50%;');
    expect(webmcpStyle?.textContent).not.toContain('right: 12px;');

    // 1. observe_surroundings (now enriched with habitat geometry & local g(h))
    const obsRes = await ctrl.invoke('arcward_observe_surroundings', {
      radiusM: 1500,
      maxItems: 8,
    });
    expect(obsRes.isError).toBeUndefined();
    const surr = obsRes.structuredContent as WebMcpObserveSurroundingsResponse;
    expect(surr.version).toBe(1);
    expect(surr.pose.pos.s).toBeCloseTo(12, 3);
    expect(surr.radar.length).toBeLessThanOrEqual(8);
    expect(surr.habitat.ends).toBe('rim');
    expect(surr.habitat.isCylinder).toBe(false);
    expect(surr.habitat.stripStatus).toBe('continuous');
    expect(surr.habitat.nearestEndCapDistM).toBeNull();
    expect(surr.habitat.microgravityZone).toBe('surface');
    expect(surr.habitat.effectiveGravityG).toBeGreaterThan(0);

    // Rate limit rejects immediate back-to-back observe call (< 500 ms).
    const obsTooFast = await ctrl.invoke('arcward_observe_surroundings');
    expect(obsTooFast.isError).toBe(true);

    // 2. sample_local_grid (after >= 500 ms)
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const gridRes = await ctrl.invoke('arcward_sample_local_grid', { size: 9, stepM: 8 });
    expect(gridRes.isError).toBeUndefined();
    const grid = gridRes.structuredContent as AgentLocalGrid;
    expect(grid.size).toBe(9);
    expect(grid.stepM).toBe(8);
    expect(grid.elevDeltaDm.length).toBe(81);
    expect(grid.surface.length).toBe(81);
    expect(grid.walkable.length).toBe(81);

    // 3. scout_for
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const scoutRes = await ctrl.invoke('arcward_scout_for', { goal: 'overlook', radiusM: 3000 });
    expect(scoutRes.isError).toBeUndefined();
    const scout = scoutRes.structuredContent as WebMcpScoutResponse;
    expect(scout.goal).toBe('overlook');
    expect(Array.isArray(scout.candidates)).toBe(true);
    clockMs += 1000;
    expect(await registered.get('arcward_scout_for')?.execute({ goal: 'landmark' })).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'Unsupported scout goal "landmark".' }],
    });

    // 4. move_to streams real physics keyframes via followPath (never teleport!).
    const moveRes = await ctrl.invoke('arcward_move_to', {
      bearingDeg: 0,
      distM: 12,
      mode: 'walk',
      maxDurationS: 4,
    });
    expect(moveRes.isError).toBeUndefined();
    const moved = moveRes.structuredContent as WebMcpMoveResponse;
    expect(['arrived', 'timeout', 'stuck']).toContain(moved.status);
    expect(moved.keyframesSent).toBeGreaterThanOrEqual(2);
    expect(simSent.some((m) => m.type === 'followPath')).toBe(true);
    expect(simSent.some((m) => m.type === 'teleport')).toBe(false);

    // 5. set_locomotion switches mode / craftTier and smooth look slew without teleporting.
    const locoRes = await ctrl.invoke('arcward_set_locomotion', {
      mode: 'walk',
      craftTier: 'flycycle',
      yawDeg: 45,
      pitchDeg: 5,
    });
    expect(locoRes.isError).toBeUndefined();
    const loco = locoRes.structuredContent as WebMcpLocomotionResponse;
    expect(loco.craftTier).toBe('flycycle');
    expect(loco.lookApplied).toEqual([45, 5]);
    expect(simSent.some((m) => m.type === 'setCraftTier' && m.tier === 'flycycle')).toBe(true);

    // 6. capture_view (rate-limited <= 1 req / 3 s, maxDim clamped to 1024).
    const capRes = await ctrl.invoke('arcward_capture_view', { maxDim: 4096 });
    expect(capRes.isError).toBeUndefined();
    const cap = capRes.structuredContent as WebMcpCapturePayload;
    expect(cap.width).toBe(4);
    expect(cap.height).toBe(4);
    expect(cap.dataUrl).toBe('data:image/webp;base64,AAAA');
    const capMsg = renderSent.find((m) => m.type === 'captureFrame');
    expect(capMsg && capMsg.type === 'captureFrame' ? capMsg.maxDim : 0).toBe(1024);

    // Immediate second capture is rejected by the 3 s budget.
    const capTooFast = await ctrl.invoke('arcward_capture_view', { maxDim: 512 });
    expect(capTooFast.isError).toBe(true);

    clockMs += WEBMCP_CAPTURE_MIN_INTERVAL_MS;
    const capAgain = await ctrl.invoke('arcward_capture_view', { maxDim: 512 });
    expect(capAgain.isError).toBeUndefined();

    // 7. probe_reticle awaits shaderDebugProbe.
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const probeRes = await ctrl.invoke('arcward_probe_reticle', { normX: 0.5, normY: 0.5 });
    expect(probeRes.isError).toBeUndefined();
    const probePayload = probeRes.structuredContent as WebMcpProbeResponse;
    expect(probePayload.probe.distanceM).toBe(42.5);

    // 8. list_world_generators returns registered generators + curated Ringworld & O'Neill presets.
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const catRes = await ctrl.invoke('arcward_list_world_generators');
    expect(catRes.isError).toBeUndefined();
    const catalog = catRes.structuredContent as WebMcpWorldGeneratorsResponse;
    const genIds = catalog.generators.map((g) => g.id);
    expect(genIds).toContain('ring-v1');
    expect(genIds).toContain('oneill-habitat-v1');
    expect(genIds).toContain('oneill-banded-v1');
    const presetIds = catalog.presets.map((p) => p.id);
    expect(presetIds).toEqual(['amber-hollow', 'island-three', 'island-three-banded', 'rama']);
    expect(catalog.activeWorld?.ends).toBe('rim');

    // 9. plan_route computes wrap-safe waypoints over @arcward/worldgen.
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const routeRes = await ctrl.invoke('arcward_plan_route', {
      bearingDeg: 0,
      distM: 400,
      steps: 8,
    });
    expect(routeRes.isError).toBeUndefined();
    const route = routeRes.structuredContent as WebMcpPlanRouteResponse;
    expect(route.waypoints.length).toBe(9);
    expect(route.totalDistanceM).toBeCloseTo(400, 0);
    expect(['walk', 'flycycle', 'fly']).toContain(route.recommendedMode);

    // Ring swap invalidates shadow world cache & broadcasts updated ring name.
    swapRing('verdant-halo');
    const latest = [...dom.events].reverse().find((e) => e.type === WEBMCP_EVENT)
      ?.detail as WebMcpStatusDetail;
    expect(latest.ring).toBe('verdant-halo');

    // `#5106` CSS hygiene check on injected stylesheet (no `!important`, no `.aw-ui[hidden]`).
    const styleNode = dom.createdNodes.find((n) => n.tag === 'style');
    expect(styleNode?.textContent).not.toContain('!important');
    expect(styleNode?.textContent).not.toContain('.aw-ui[hidden]');
    expect(styleNode?.textContent).toContain('body:has(.aw-ui.aw-clean)');

    // stop() aborts signals, calls unregisterTool for all 21 tools, removes pill, and rejects calls.
    ctrl.stop();
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(unregistered.length).toBe(21);
    expect(dom.isRemoved).toBe(true);
    expect(dom.win.listenerCount(WEBMCP_WEATHER_EVENT)).toBe(0);
    const afterStop = await ctrl.invoke('arcward_observe_surroundings');
    expect(afterStop.isError).toBe(true);
  });

  it("enriches observe_surroundings with O'Neill Option B geometry & g(h), and warns on window strips & end-caps in plan_route", async () => {
    const bandedSpec = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    const { app, setPos } = makeFakeApp('island-three-banded', {
      specOverride: bandedSpec,
      initialPos: { ts0: 0, s: 500, u: 10_000, h: 0 },
    });
    const dom = makeStubDom();
    let clockMs = 20_000;

    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      modelContext: null,
      now: () => clockMs,
    });

    // Land strip #0 at surface (h = 0) -> 1.00 g, starboard end-cap 6,000 m away.
    const landRes = await ctrl.invoke('arcward_observe_surroundings');
    expect(landRes.isError).toBeUndefined();
    const land = landRes.structuredContent as WebMcpObserveSurroundingsResponse;
    expect(land.habitat.isCylinder).toBe(true);
    expect(land.habitat.ends).toBe('caps');
    expect(land.habitat.bands).toBe(6);
    expect(land.habitat.generator).toBe('oneill-banded-v1');
    expect(land.habitat.interiorDiameterM).toBeCloseTo(bandedSpec.radiusM * 2, 0);
    expect(land.habitat.nearestEndCapDistM).toBeCloseTo(6_000, 0);
    expect(land.habitat.endCapSide).toBe('starboard');
    expect(land.habitat.stripStatus).toBe('land');
    expect(land.habitat.stripIndex).toBe(0);
    expect(land.habitat.windowPairCount).toBe(3);
    expect(land.habitat.effectiveGravityG).toBeCloseTo(1, 2);
    expect(land.habitat.microgravityZone).toBe('surface');

    // Window strip #1 at 85% axial height -> micro-g (~0.15 g) & port end-cap 4,000 m away.
    setPos({ ts0: 0, s: 4_500, u: -12_000, h: bandedSpec.radiusM * 0.85 });
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const winRes = await ctrl.invoke('arcward_observe_surroundings');
    expect(winRes.isError).toBeUndefined();
    const winObs = winRes.structuredContent as WebMcpObserveSurroundingsResponse;
    expect(winObs.habitat.stripStatus).toBe('window');
    expect(winObs.habitat.stripIndex).toBe(1);
    expect(winObs.habitat.endCapSide).toBe('port');
    expect(winObs.habitat.nearestEndCapDistM).toBeCloseTo(4_000, 0);
    expect(winObs.habitat.effectiveGravityG).toBeCloseTo(0.15, 2);
    expect(winObs.habitat.microgravityZone).toBe('micro-g');
    expect(winObs.habitat.zeroGFactor).toBeCloseTo(0.85, 2);

    // Route crossing from land strip #0 into window strip #1 emits window_strip & recommends fly.
    setPos({ ts0: 0, s: 3_000, u: 0, h: 10 });
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const crossRes = await ctrl.invoke('arcward_plan_route', {
      bearingDeg: 0,
      distM: 2_000,
      steps: 8,
    });
    expect(crossRes.isError).toBeUndefined();
    const crossRoute = crossRes.structuredContent as WebMcpPlanRouteResponse;
    expect(crossRoute.warnings.some((w) => w.code === 'window_strip')).toBe(true);
    expect(crossRoute.recommendedMode).toBe('fly');
    expect(crossRoute.habitat.stripStatus).toBe('window');

    // Route pushing past starboard end-cap clamps safely & emits end_cap_boundary.
    setPos({ ts0: 0, s: 500, u: 15_500, h: 10 });
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const capRes = await ctrl.invoke('arcward_plan_route', {
      bearingDeg: 90,
      distM: 2_000,
      steps: 6,
    });
    expect(capRes.isError).toBeUndefined();
    const capRoute = capRes.structuredContent as WebMcpPlanRouteResponse;
    expect(capRoute.clampedToBounds).toBe(true);
    expect(capRoute.warnings.some((w) => w.code === 'end_cap_boundary')).toBe(true);

    // Wrap-safe stepping backward across s = 0 seam wraps ts0 cleanly into [0, tilesPerRing).
    setPos({ ts0: 0, s: 10, u: 0, h: 10 });
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const wrapRes = await ctrl.invoke('arcward_plan_route', {
      bearingDeg: 180,
      distM: 200,
      steps: 4,
    });
    expect(wrapRes.isError).toBeUndefined();
    const wrapRoute = wrapRes.structuredContent as WebMcpPlanRouteResponse;
    const lastWp = wrapRoute.waypoints[wrapRoute.waypoints.length - 1];
    expect(lastWp?.pos.ts0).toBeGreaterThan(0);

    // Invalid plan_route arguments return a clear error.
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const badRes = await ctrl.invoke('arcward_plan_route', {});
    expect(badRes.isError).toBe(true);

    // Pause blocks both new v2 tools too.
    ctrl.setPaused(true);
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const pausedCat = await ctrl.invoke('arcward_list_world_generators');
    expect(pausedCat.isError).toBe(true);
    const pausedRoute = await ctrl.invoke('arcward_plan_route', { bearingDeg: 0, distM: 100 });
    expect(pausedRoute.isError).toBe(true);

    ctrl.stop();
  });

  it('enforces Human Sovereignty Pause / Take Over via pill button and Alt+Shift+M with full hotkey guards', async () => {
    const { app } = makeFakeApp('amber-hollow');
    const dom = makeStubDom();
    let clockMs = 5_000;

    // Works cleanly even when navigator.modelContext is unavailable (null).
    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      modelContext: null,
      now: () => clockMs,
    });
    expect(ctrl.registeredWithBrowser).toBe(false);
    expect(ctrl.paused).toBe(false);

    // Clicking Pause / Take Over blocks all agent calls immediately.
    dom.clickPillButton();
    expect(ctrl.paused).toBe(true);
    const blocked = await ctrl.invoke('arcward_observe_surroundings');
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0]?.text).toContain('paused');

    // Alt+Shift+M resumes agent control cleanly.
    dom.win.dispatchKey({ code: 'KeyM', altKey: true, shiftKey: true });
    expect(ctrl.paused).toBe(false);
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const allowed = await ctrl.invoke('arcward_observe_surroundings');
    expect(allowed.isError).toBeUndefined();

    // Hotkey guard matrix: plain M, repeat, IME, editable input, Shadow DOM, open modal, .aw-clean.
    const mkKey = (over: Record<string, unknown> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: true,
        code: 'KeyM',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;

    expect(shouldIgnoreWebMcpHotkey(mkKey(), dom.doc as unknown as Document)).toBe(false);
    expect(shouldIgnoreWebMcpHotkey(mkKey({ altKey: false }), dom.doc as unknown as Document)).toBe(
      true,
    );
    expect(shouldIgnoreWebMcpHotkey(mkKey({ repeat: true }), dom.doc as unknown as Document)).toBe(
      true,
    );
    expect(
      shouldIgnoreWebMcpHotkey(mkKey({ isComposing: true }), dom.doc as unknown as Document),
    ).toBe(true);
    const inputEl = { tagName: 'INPUT', type: 'text' };
    expect(
      shouldIgnoreWebMcpHotkey(
        mkKey({ composedPath: () => [inputEl] }),
        dom.doc as unknown as Document,
      ),
    ).toBe(true);
    const cleanDoc = {
      ...dom.doc,
      querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? {} : null),
    };
    expect(shouldIgnoreWebMcpHotkey(mkKey(), cleanDoc as unknown as Document)).toBe(true);

    ctrl.stop();
  });

  it('exposes WebMCP v3 get_environment_telemetry (g(h), tAt() daylight, window weather), route avoidWindowStrips, and preview_world_generator', async () => {
    const bandedSpec = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    const startPos: RingPos = { ts0: 0, s: 3_000, u: 0, h: bandedSpec.radiusM * 0.7 };
    const { app, setPos, setTimeS } = makeFakeApp('island-three-banded', {
      specOverride: bandedSpec,
      initialPos: startPos,
      initialTimeS: timeForT(bandedSpec, startPos, 0.5),
    });
    const dom = makeStubDom();
    let clockMs = 30_000;

    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      modelContext: null,
      now: () => clockMs,
    });

    // 1. Live environment telemetry at local noon (no weather yet).
    const noonRes = await ctrl.invoke('arcward_get_environment_telemetry');
    expect(noonRes.isError).toBeUndefined();
    const noon = noonRes.structuredContent as WebMcpEnvironmentTelemetryResponse;
    expect(noon.ring).toBe('island-three-banded');
    expect(noon.radiusM).toBeCloseTo(bandedSpec.radiusM, 0);
    expect(noon.circumferenceM).toBeCloseTo(bandedSpec.circumferenceM, 0);
    expect(noon.habitat.isCylinder).toBe(true);
    expect(noon.habitat.stripStatus).toBe('land');
    expect(noon.habitat.effectiveGravityG).toBeCloseTo(0.3, 2);
    expect(noon.solar.phase).toBe('day');
    expect(noon.solar.daylight).toBeGreaterThan(0.95);
    expect(noon.weather).toBeNull();
    expect(noon.activeFlags).toContain(WEBMCP_FLAG);

    // Dispatch a real WeatherHudSnapshot (no explicit `.severity`) on window & shift to local midnight.
    dom.win.dispatchWindowEvent(WEBMCP_WEATHER_EVENT, {
      ringKey: 'island-three-banded',
      precipKind: 'rain',
      precipRate: 0.65,
      windSpeedMps: 19.2,
      cloudCover: 0.85,
      visibilityM: 2_400,
      stormCellDistM: 3_500,
    });
    setTimeS(timeForT(bandedSpec, startPos, 0));
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const nightRes = await ctrl.invoke('arcward_get_environment_telemetry');
    expect(nightRes.isError).toBeUndefined();
    const night = nightRes.structuredContent as WebMcpEnvironmentTelemetryResponse;
    expect(night.solar.phase).toBe('night');
    expect(night.solar.daylight).toBeLessThan(0.05);
    expect(night.weather?.severity).toBe('warning');
    expect(night.weather?.stormCellDistM).toBe(3_500);
    expect(night.weather?.windSpeedMps).toBe(19.2);

    // 2. Upgraded plan_route: targetS/targetU + minHeightM/maxHeightM + avoidWindowStrips ground detour.
    setPos({ ts0: 0, s: 3_000, u: 0, h: 10 });
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const detourRes = await ctrl.invoke('arcward_plan_route', {
      targetS: 5_000,
      targetU: 150,
      steps: 8,
      avoidWindowStrips: true,
    });
    expect(detourRes.isError).toBeUndefined();
    const detour = detourRes.structuredContent as WebMcpPlanRouteResponse;
    expect(detour.reroutedAroundWindowStrip).toBe(true);
    expect(detour.waypoints.every((w) => w.stripStatus === 'land')).toBe(true);
    expect(detour.minHeightM).toBeLessThanOrEqual(detour.maxHeightM);
    expect(detour.warnings.some((w) => w.code === 'window_strip')).toBe(true);

    // 3. preview_world_generator across ring & O'Neill Option B + validation errors.
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const ringPreviewRes = await ctrl.invoke('arcward_preview_world_generator', {
      generator: 'ring-v1',
      seed: 'Test Preview!',
      samples: 24,
    });
    expect(ringPreviewRes.isError).toBeUndefined();
    const ringPreview = ringPreviewRes.structuredContent as WebMcpPreviewWorldGeneratorResponse;
    expect(ringPreview.generator.id).toBe('ring-v1');
    expect(ringPreview.config.seed).toBe('test-preview');
    expect(ringPreview.config.ends).toBe('rim');
    expect(ringPreview.terrain.sampleCount).toBeGreaterThanOrEqual(24);
    expect(ringPreview.terrain.minElevationM).toBeLessThanOrEqual(
      ringPreview.terrain.maxElevationM,
    );
    expect(ringPreview.terrain.oceanFraction).toBeGreaterThanOrEqual(0);
    expect(ringPreview.terrain.oceanFraction).toBeLessThanOrEqual(1);
    expect(ringPreview.launchUrl).toContain('/r/test-preview?');
    expect(ringPreview.launchUrl).toContain('gen=ring-v1');
    expect(ringPreview.launchUrl).toContain('living-explore');

    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const cylPreviewRes = await ctrl.invoke('arcward_preview_world_generator', {
      generator: 'oneill-banded-v1',
      ends: 'caps',
      bands: 6,
    });
    expect(cylPreviewRes.isError).toBeUndefined();
    const cylPreview = cylPreviewRes.structuredContent as WebMcpPreviewWorldGeneratorResponse;
    expect(cylPreview.config.ends).toBe('caps');
    expect(cylPreview.config.bands).toBe(6);
    expect(cylPreview.launchUrl).toContain('oneill-cylinder');
    expect(cylPreview.launchUrl).toContain('ends=caps');
    expect(cylPreview.launchUrl).toContain('bands=6');
    expect(cylPreview.launchUrl).toContain('cylinder=island-three-banded');

    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const singleBandPreviewRes = await ctrl.invoke('arcward_preview_world_generator', {
      generator: 'oneill-habitat-v1',
      ends: 'caps',
      bands: 1,
    });
    expect(singleBandPreviewRes.isError).toBeUndefined();
    const singleBandPreview =
      singleBandPreviewRes.structuredContent as WebMcpPreviewWorldGeneratorResponse;
    expect(singleBandPreview.launchUrl).toContain('ends=caps');
    expect(singleBandPreview.launchUrl).toContain('bands=1');
    expect(singleBandPreview.launchUrl).toContain('cylinder=island-three');
    expect(singleBandPreview.launchUrl).not.toContain('cylinder=island-three-banded');

    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const unknownGenRes = await ctrl.invoke('arcward_preview_world_generator', {
      generator: 'nonexistent-gen-v9',
    });
    expect(unknownGenRes.isError).toBe(true);

    ctrl.stop();
    expect(dom.win.listenerCount(WEBMCP_WEATHER_EVENT)).toBe(0);
  });

  it('supports WebMCP v4 arcward_get_world_catalog & arcward_navigate_habitat with Option B even/odd band normalization and window snapping', async () => {
    const baseBanded = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    const bandedSpec: RingSpec = {
      ...baseBanded,
      bands: 3, // odd bands=3 -> normalizes to 6 alternating 3L+3W strips!
    };
    const { app, simSent } = makeFakeApp('island-three-banded', {
      specOverride: bandedSpec,
    });
    const dom = makeStubDom();
    const clockMs = 10_000;

    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      modelContext: null,
      now: () => clockMs,
    });

    // 1. 12th tool: arcward_get_world_catalog dynamically reads live @arcward/worldgen registry.
    const catRes = await ctrl.invoke('arcward_get_world_catalog', {});
    expect(catRes.isError).toBeUndefined();
    const cat = catRes.structuredContent as WebMcpWorldCatalogResponse;
    const liveGens = listWorldGenerators();
    expect(cat.generatorCount).toBe(liveGens.length);
    expect(cat.generators.map((g) => g.id)).toEqual(liveGens.map((g) => g.id));
    expect(cat.activeWorld?.habitatClass).toBe('Island Three');
    expect(cat.activeWorld?.ends).toBe('caps');
    expect(cat.activeWorld?.bands).toBe(3);
    expect(cat.activeWorld?.normalizedStripCount).toBe(6);
    expect(cat.activeWorld?.landStripCount).toBe(3);
    expect(cat.activeWorld?.windowStripCount).toBe(3);

    // 2. 13th tool: arcward_navigate_habitat snaps targets on Glass Window Strip 1 (s=5120 on C=20480)
    //    cleanly onto an adjacent Land Strip interior when avoidWindowStrips defaults to true.
    simSent.length = 0;
    const snapRes = await ctrl.invoke('arcward_navigate_habitat', {
      s: 5_120,
      u: 100,
      mode: 'walk',
    });
    expect(snapRes.isError).toBeUndefined();
    const snapped = snapRes.structuredContent as WebMcpNavigateHabitatResponse;
    expect(snapped.snappedFromWindow).toBe(true);
    expect(snapped.stripStatus).toBe('land');
    expect(snapped.landStripIndex).not.toBeNull();
    expect(snapped.mode).toBe('walk');
    expect(simSent.some((m) => m.type === 'setMode' && m.mode === 'walk')).toBe(true);
    expect(simSent.some((m) => m.type === 'teleport')).toBe(true);

    // 3. Direct jump to landStripIndex=2 lands squarely on Land Strip 2 (stripIndex=4).
    simSent.length = 0;
    const jumpRes = await ctrl.invoke('arcward_navigate_habitat', {
      landStripIndex: 2,
      mode: 'walk',
    });
    expect(jumpRes.isError).toBeUndefined();
    const jumped = jumpRes.structuredContent as WebMcpNavigateHabitatResponse;
    expect(jumped.snappedFromWindow).toBe(false);
    expect(jumped.stripStatus).toBe('land');
    expect(jumped.stripIndex).toBe(4);
    expect(jumped.landStripIndex).toBe(2);

    // 4. Fly mode with avoidWindowStrips=false permits flying over glass window strip while
    //    clamping excessive altitude <= 0.85 * R and excessive |u| inside end-cap safety margin.
    const flyRes = await ctrl.invoke('arcward_navigate_habitat', {
      s: 5_120,
      u: bandedSpec.widthM * 0.9,
      altitudeM: bandedSpec.radiusM * 2,
      mode: 'fly',
      avoidWindowStrips: false,
    });
    expect(flyRes.isError).toBeUndefined();
    const flown = flyRes.structuredContent as WebMcpNavigateHabitatResponse;
    expect(flown.stripStatus).toBe('window');
    expect(flown.snappedFromWindow).toBe(false);
    expect(flown.clampedU).toBe(true);
    expect(flown.clampedAltitude).toBe(true);
    expect(flown.h).toBeLessThanOrEqual(bandedSpec.radiusM * 0.85 + 0.1);

    // 5. Rejects out-of-range landStripIndex and respects human Pause / Take Over sovereignty.
    const badStripRes = await ctrl.invoke('arcward_navigate_habitat', { landStripIndex: 5 });
    expect(badStripRes.isError).toBe(true);

    ctrl.setPaused(true);
    const pausedNavRes = await ctrl.invoke('arcward_navigate_habitat', { landStripIndex: 0 });
    expect(pausedNavRes.isError).toBe(true);

    ctrl.stop();
  });

  it('supports WebMCP v5 arcward_compare_generators (14th) & arcward_get_expedition_brief (15th) with Option B parity', async () => {
    const baseBanded = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    // Use odd `bands: 3` to verify Option B normalization (`3` -> `3L+3W`) across both v5 tools
    const { app } = makeFakeApp('island-three-banded', {
      specOverride: { ...baseBanded, bands: 3 },
    });
    const dom = makeStubDom();
    let clockMs = 1_000;
    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      now: () => clockMs,
    });

    // 1. 14th tool: arcward_compare_generators compares up to 6 biomes with Option B safePos
    const cmpRes = await ctrl.invoke('arcward_compare_generators', {
      generators: ['oneill-banded-v1', 'alpine-fjord-v1', 'mesa-buttes-v1', 'basalt-columns-v1'],
      ends: 'caps',
      bands: 6,
    });
    expect(cmpRes.isError).toBeUndefined();
    const cmp = cmpRes.structuredContent as {
      count: number;
      comparisons: {
        id: string;
        minH: number;
        maxH: number;
        reliefM: number;
        landFraction: number;
        waterFraction: number;
        optionBSafe: boolean;
        stripStatus: string;
        launchUrl: string;
      }[];
    };
    expect(cmp.count).toBe(4);
    for (const item of cmp.comparisons) {
      expect(item.maxH).toBeGreaterThanOrEqual(item.minH);
      expect(item.reliefM).toBeCloseTo(item.maxH - item.minH, 1);
      expect(item.landFraction + item.waterFraction).toBeCloseTo(1, 2);
      expect(item.optionBSafe).toBe(true);
      expect(item.stripStatus).not.toBe('window');
      expect(item.launchUrl).toContain('bands=6');
    }

    // Rejects unknown generator IDs & >6 generators
    clockMs += 600;
    const badGenRes = await ctrl.invoke('arcward_compare_generators', {
      generators: ['nonexistent-biome-v9'],
    });
    expect(badGenRes.isError).toBe(true);

    clockMs += 600;
    const tooManyRes = await ctrl.invoke('arcward_compare_generators', {
      generators: [
        'ring-v1',
        'alpine-fjord-v1',
        'desert-dunes-v1',
        'coral-atoll-v1',
        'mesa-buttes-v1',
        'basalt-columns-v1',
        'karst-towers-v1',
      ],
    });
    expect(tooManyRes.isError).toBe(true);

    // 2. 15th tool: arcward_get_expedition_brief synthesizes Markdown + JSON field briefing
    clockMs += 600;
    const briefRes = await ctrl.invoke('arcward_get_expedition_brief');
    expect(briefRes.isError).toBeUndefined();
    const brief = briefRes.structuredContent as {
      ring: string;
      habitatClass: string;
      normalizedStripCount: number;
      landStripCount: number;
      windowStripCount: number;
      avoidWindowStripsRecommended: boolean;
      landStrips: { stripNumber: number }[];
      suggestedCalls: { tool: string }[];
      briefMarkdown: string;
    };
    expect(brief.ring).toBe('island-three-banded');
    expect(brief.habitatClass).toBe('Island Three');
    expect(brief.normalizedStripCount).toBe(6);
    expect(brief.landStripCount).toBe(3);
    expect(brief.windowStripCount).toBe(3);
    expect(brief.avoidWindowStripsRecommended).toBe(true);
    expect(brief.landStrips).toHaveLength(3);
    expect(brief.suggestedCalls.map((c) => c.tool)).toContain('arcward_plan_route');
    expect(brief.briefMarkdown).toContain('Land Strip 1/3');
    expect(brief.briefMarkdown).toContain('Land Strip 3/3');

    ctrl.stop();
  });

  it('supports WebMCP v6 arcward_plan_scenic_circuit (16th tool) with Option B land-strip targeting & startNow camera jump', async () => {
    const baseBanded = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    const { app, simSent } = makeFakeApp('island-three-banded', {
      specOverride: { ...baseBanded, bands: 3 },
    });
    const dom = makeStubDom();
    let clockMs = 1_000;
    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      now: () => clockMs,
    });

    expect(ctrl.status().toolCount).toBe(21);

    // 1. Dry-run plan (startNow: false): computes 6 Option B land-strip stops without moving camera
    const dryRes = await ctrl.invoke('arcward_plan_scenic_circuit', {
      stops: 6,
      mode: 'soar',
      loop: true,
      startNow: false,
    });
    expect(dryRes.isError).toBeUndefined();
    const dry = dryRes.structuredContent as {
      habitatClass: string;
      normalizedBandPairs: number;
      started: boolean;
      optionBSafe: boolean;
      totalDistanceM: number;
      totalKm: number;
      waypoints: { stripKind: string; targetAltM: number; label: string }[];
      shareUrl: string;
    };
    expect(dry.habitatClass).toBe('Island Three');
    expect(dry.normalizedBandPairs).toBe(3);
    expect(dry.started).toBe(false);
    expect(dry.optionBSafe).toBe(true);
    expect(dry.waypoints).toHaveLength(6);
    expect(dry.totalDistanceM).toBeGreaterThan(0);
    expect(dry.totalKm).toBeCloseTo(dry.totalDistanceM / 1_000, 1);
    expect(dry.shareUrl).toContain('ends=caps');
    for (const wp of dry.waypoints) {
      expect(wp.stripKind).toBe('land');
      expect(wp.targetAltM).toBeLessThanOrEqual(baseBanded.radiusM * 0.85 + 0.5);
      expect(wp.label).toContain('Land Strip');
    }
    expect(simSent.length).toBe(0);

    // 2. Live startNow: true switches mode and jumps/orients camera to Stop 1
    clockMs += 600;
    const launchRes = await ctrl.invoke('arcward_plan_scenic_circuit', {
      stops: 4,
      mode: 'fly',
      loop: true,
      startNow: true,
    });
    expect(launchRes.isError).toBeUndefined();
    const launched = launchRes.structuredContent as {
      started: boolean;
      waypoints: { pos: unknown }[];
    };
    expect(launched.started).toBe(true);
    expect(simSent.some((m) => m.type === 'setMode' && m.mode === 'fly')).toBe(true);
    expect(simSent.some((m) => m.type === 'teleport')).toBe(true);

    // 3. Rejects out-of-range stops / invalid mode and respects human Pause / Take Over sovereignty
    clockMs += 600;
    expect((await ctrl.invoke('arcward_plan_scenic_circuit', { stops: 2 })).isError).toBe(true);
    clockMs += 600;
    expect((await ctrl.invoke('arcward_plan_scenic_circuit', { stops: 7 })).isError).toBe(true);
    clockMs += 600;
    expect((await ctrl.invoke('arcward_plan_scenic_circuit', { mode: 'warp' })).isError).toBe(true);

    ctrl.setPaused(true);
    expect(
      (await ctrl.invoke('arcward_plan_scenic_circuit', { stops: 4, startNow: true })).isError,
    ).toBe(true);

    ctrl.stop();
  });

  it('supports WebMCP v7 arcward_find_landmark_vista (17th) & arcward_get_terrain_profile (18th) with Option B parity & Pause sovereignty', async () => {
    const baseBanded = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    // Odd `bands: 3` -> normalizes cleanly to 6 alternating 3L+3W strips (`normalizedBandPairs: 3`).
    const { app, simSent } = makeFakeApp('island-three-banded', {
      specOverride: { ...baseBanded, bands: 3 },
    });
    const dom = makeStubDom();
    let clockMs = 1_000;
    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      now: () => clockMs,
    });

    expect(ctrl.status().toolCount).toBe(21);

    // 1. 17th tool: arcward_find_landmark_vista (read-only sweep on Option B cylinder)
    const vistaRes = await ctrl.invoke('arcward_find_landmark_vista', {
      feature: 'option-b-seam',
      count: 3,
    });
    expect(vistaRes.isError).toBeUndefined();
    const vista = vistaRes.structuredContent as WebMcpLandmarkVistaResponse;
    expect(vista.requestedFeature).toBe('option-b-seam');
    expect(vista.habitatClass).toBe('Island Three');
    expect(vista.normalizedBandPairs).toBe(3);
    expect(vista.optionBSafe).toBe(true);
    expect(vista.registeredGeneratorsCount).toBeGreaterThanOrEqual(20);
    expect(vista.jumpedToRank).toBeNull();
    expect(vista.vistas).toHaveLength(3);
    expect(vista.vistas[0]?.rank).toBe(1);
    for (const v of vista.vistas) {
      expect(v.stripKind).toBe('land');
      expect(v.cameraAltM).toBeLessThanOrEqual(baseBanded.radiusM * 0.85 + 0.5);
      expect(v.shareUrl).toContain('ends=caps');
      expect(Number.isFinite(v.lookHeadingDeg)).toBe(true);
      expect(Number.isFinite(v.localReliefM)).toBe(true);
    }
    expect(simSent.length).toBe(0);

    // 2. jumpToRank: 1 switches to fly mode and teleports/orients straight to Vista #1
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const jumpRes = await ctrl.invoke('arcward_find_landmark_vista', {
      feature: 'peak',
      count: 2,
      jumpToRank: 1,
    });
    expect(jumpRes.isError).toBeUndefined();
    const jumped = jumpRes.structuredContent as WebMcpLandmarkVistaResponse;
    expect(jumped.jumpedToRank).toBe(1);
    expect(jumped.vistas).toHaveLength(2);
    expect(simSent.some((m) => m.type === 'setMode' && m.mode === 'fly')).toBe(true);
    expect(simSent.some((m) => m.type === 'teleport')).toBe(true);

    // 3. Rejects invalid feature, out-of-range count, out-of-range jumpToRank
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    expect((await ctrl.invoke('arcward_find_landmark_vista', { feature: 'crater' })).isError).toBe(
      true,
    );
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    expect((await ctrl.invoke('arcward_find_landmark_vista', { count: 0 })).isError).toBe(true);
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    expect((await ctrl.invoke('arcward_find_landmark_vista', { count: 6 })).isError).toBe(true);
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    expect(
      (await ctrl.invoke('arcward_find_landmark_vista', { count: 2, jumpToRank: 3 })).isError,
    ).toBe(true);

    // 4. 18th tool: arcward_get_terrain_profile returns compact 12-slice digest & live flags
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const profileRes = await ctrl.invoke('arcward_get_terrain_profile');
    expect(profileRes.isError).toBeUndefined();
    const profile = profileRes.structuredContent as WebMcpTerrainProfileResponse;
    expect(profile.ringKey).toContain('island-three-banded');
    expect(profile.habitatClass).toBe('Island Three');
    expect(profile.registeredGeneratorsCount).toBeGreaterThanOrEqual(20);
    expect(profile.crossSection).toHaveLength(12);
    expect(profile.elevationStats.minM).toBeLessThanOrEqual(profile.elevationStats.meanM + 0.01);
    expect(profile.elevationStats.meanM).toBeLessThanOrEqual(profile.elevationStats.maxM + 0.01);
    expect(profile.elevationStats.reliefM).toBeGreaterThanOrEqual(0);
    expect(profile.elevationStats.oceanFractionPct).toBeGreaterThanOrEqual(0);
    expect(profile.elevationStats.oceanFractionPct).toBeLessThanOrEqual(100);
    expect(profile.highestPeak.stripKind).toBe('land');
    expect(profile.optionBStrips.isOptionB).toBe(true);
    expect(profile.optionBStrips.stripCount).toBe(6);
    expect(profile.optionBStrips.landStrips).toBe(3);
    expect(profile.optionBStrips.windowStrips).toBe(3);
    expect(profile.recommendedRenderFlags).toContain('oneill-cylinder');
    expect(profile.recommendedRenderFlags).toContain('oneill-mirror-glint');
    expect(profile.shareUrl).toContain('ends=caps');

    // Deterministic repeat check on same loaded ring
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const profileRes2 = await ctrl.invoke('arcward_get_terrain_profile');
    expect(profileRes2.structuredContent).toEqual(profile);

    // 5. Human Pause / Take Over sovereignty blocks jumpToRank while allowing read-only calls
    ctrl.setPaused(true);
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    expect(
      (await ctrl.invoke('arcward_find_landmark_vista', { feature: 'ridge', jumpToRank: 1 }))
        .isError,
    ).toBe(true);

    ctrl.stop();
  });

  it('keeps arcward_find_landmark_vista & arcward_get_terrain_profile clean on classic Ringworld & even 6-band Option B', async () => {
    const { app } = makeFakeApp('amber-hollow');
    const dom = makeStubDom();
    let clockMs = 1_000;
    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      now: () => clockMs,
    });

    for (const feature of ['peak', 'shoreline', 'valley', 'ridge'] as const) {
      clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
      const res = await ctrl.invoke('arcward_find_landmark_vista', { feature, count: 2 });
      expect(res.isError).toBeUndefined();
      const data = res.structuredContent as WebMcpLandmarkVistaResponse;
      expect(data.requestedFeature).toBe(feature);
      expect(data.vistas).toHaveLength(2);
      expect(data.normalizedBandPairs).toBe(0);
      expect(data.optionBSafe).toBe(true);
      expect(data.vistas[0]?.stripKind).toBe('continuous');
    }

    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const profRes = await ctrl.invoke('arcward_get_terrain_profile');
    expect(profRes.isError).toBeUndefined();
    const prof = profRes.structuredContent as WebMcpTerrainProfileResponse;
    expect(prof.optionBStrips.isOptionB).toBe(false);
    expect(prof.optionBStrips.stripCount).toBe(0);
    expect(prof.crossSection).toHaveLength(12);
    expect(prof.recommendedRenderFlags.length).toBeGreaterThan(0);

    ctrl.stop();

    // Even `bands: 6` Option B cylinder normalizes identically to 3L+3W
    const evenBanded = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    const { app: app6 } = makeFakeApp('island-three-banded', {
      specOverride: { ...evenBanded, bands: 6 },
    });
    const dom6 = makeStubDom();
    const ctrl6 = attachWebMcp(app6, {
      doc: dom6.doc as unknown as Document,
      win: dom6.win as unknown as Window,
      now: () => 5_000,
    });
    const prof6Res = await ctrl6.invoke('arcward_get_terrain_profile');
    expect(prof6Res.isError).toBeUndefined();
    const prof6 = prof6Res.structuredContent as WebMcpTerrainProfileResponse;
    expect(prof6.optionBStrips.isOptionB).toBe(true);
    expect(prof6.optionBStrips.stripCount).toBe(6);
    expect(prof6.optionBStrips.landStrips).toBe(3);
    expect(prof6.optionBStrips.windowStrips).toBe(3);
    ctrl6.stop();
  });

  it('supports WebMCP v8 arcward_plan_orbital_launch (19th) & arcward_get_transit_and_caves (20th) with Option B parity & Pause sovereignty', async () => {
    const baseBanded = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    // Odd `bands: 3` -> normalizes cleanly to 3L+3W (`normalizedBandPairs: 3`).
    const { app, simSent } = makeFakeApp('island-three-banded', {
      specOverride: { ...baseBanded, bands: 3 },
    });
    const dom = makeStubDom();
    let clockMs = 1_000;
    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      now: () => clockMs,
    });

    expect(ctrl.status().toolCount).toBe(21);

    // 1. 19th tool: arcward_plan_orbital_launch on O'Neill Option B cylinder
    const launchRes = await ctrl.invoke('arcward_plan_orbital_launch', {
      targetRingKey: 'amber-hollow',
    });
    expect(launchRes.isError).toBeUndefined();
    const launch = launchRes.structuredContent as WebMcpOrbitalLaunchResponse;
    expect(launch.habitatClass).toBe('Island Three');
    expect(launch.isCylinder).toBe(true);
    expect(launch.normalizedBandPairs).toBe(3);
    expect(launch.optionBSafe).toBe(true);
    expect(launch.registeredGeneratorsCount).toBeGreaterThanOrEqual(22);
    expect(launch.port.dockingType).toBe('axial-endcap-hub');
    expect(launch.port.stripKind).not.toBe('window');
    expect(launch.port.pos.h).toBeLessThanOrEqual(baseBanded.radiusM * 0.85 + 0.5);
    expect(launch.port.dockPos.h).toBeLessThanOrEqual(baseBanded.radiusM * 0.85 + 0.5);
    expect(launch.solarMirrors.mirrorCount).toBe(3);
    expect(launch.solarMirrors.mirrorTiltDeg).toBe(45);
    expect(launch.buildersJumpGate.targetRingKey).toBe('amber-hollow');
    const launchUrl = new URL(launch.shareUrl);
    expect(launchUrl.searchParams.get('flags')).toBe(
      'system-space,builders-gate,rim-launch-plumes,orbital-relays',
    );

    // Rejects traversal / colon targetRingKey
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    expect(
      (await ctrl.invoke('arcward_plan_orbital_launch', { targetRingKey: '../evil' })).isError,
    ).toBe(true);
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    expect(
      (await ctrl.invoke('arcward_plan_orbital_launch', { targetRingKey: 'bad:colon' })).isError,
    ).toBe(true);

    // 2. 20th tool: arcward_get_transit_and_caves (read-only query)
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const tcRes = await ctrl.invoke('arcward_get_transit_and_caves', {
      radiusM: 40_000,
      maxHubs: 6,
      maxCaves: 6,
    });
    expect(tcRes.isError).toBeUndefined();
    const tc = tcRes.structuredContent as WebMcpTransitAndCavesResponse;
    expect(tc.habitatClass).toBe('Island Three');
    expect(tc.normalizedBandPairs).toBe(3);
    expect(tc.optionBSafe).toBe(true);
    expect(tc.registeredGeneratorsCount).toBeGreaterThanOrEqual(22);
    expect(tc.jumpedToHubIndex).toBeNull();
    expect(tc.transitSummary.rowCount).toBeGreaterThan(0);
    for (const hub of tc.transitSummary.hubs) {
      expect(hub.stripKind).not.toBe('window');
    }
    for (const ent of tc.caveSummary.entrances) {
      expect(ent.stripKind).not.toBe('window');
    }
    expect(simSent.length).toBe(0);

    // 3. Optional jumpToHubIndex: 1 teleports camera straight to Hub #1 (when hubs discovered)
    if (tc.transitSummary.hubs.length > 0) {
      clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
      const jumpRes = await ctrl.invoke('arcward_get_transit_and_caves', {
        radiusM: 40_000,
        jumpToHubIndex: 1,
      });
      expect(jumpRes.isError).toBeUndefined();
      const jumped = jumpRes.structuredContent as WebMcpTransitAndCavesResponse;
      expect(jumped.jumpedToHubIndex).toBe(1);
      expect(simSent.some((m) => m.type === 'setMode' && m.mode === 'fly')).toBe(true);
      expect(simSent.some((m) => m.type === 'teleport')).toBe(true);
    }

    // 4. Rejects out-of-range args and respects Human Pause / Take Over sovereignty
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    expect((await ctrl.invoke('arcward_get_transit_and_caves', { radiusM: 500 })).isError).toBe(
      true,
    );
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    expect((await ctrl.invoke('arcward_get_transit_and_caves', { maxHubs: 9 })).isError).toBe(true);

    ctrl.setPaused(true);
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    expect(
      (await ctrl.invoke('arcward_get_transit_and_caves', { jumpToHubIndex: 1 })).isError,
    ).toBe(true);

    ctrl.stop();

    // 5. Classic open Ringworld parity
    const { app: openApp } = makeFakeApp('amber-hollow');
    const openDom = makeStubDom();
    const openCtrl = attachWebMcp(openApp, {
      doc: openDom.doc as unknown as Document,
      win: openDom.win as unknown as Window,
      now: () => 5_000,
    });
    const openLaunchRes = await openCtrl.invoke('arcward_plan_orbital_launch');
    expect(openLaunchRes.isError).toBeUndefined();
    const openLaunch = openLaunchRes.structuredContent as WebMcpOrbitalLaunchResponse;
    expect(openLaunch.isCylinder).toBe(false);
    expect(openLaunch.port.dockingType).toBe('rim-wall-gantry');
    expect(openLaunch.launchAzimuthDeg).toBe(0);
    expect(openLaunch.solarMirrors.mirrorCount).toBe(0);
    openCtrl.stop();
  });

  it('v9 exposes passive M3-M6 liveActivity telemetry, defaulted oneill-banded-v1 3L+3W strips, >= 24 generators, body.aw-clean & IME 229 guards, and forced-colors :disabled without !important', async () => {
    // 1. Defaulted oneill-banded-v1 (omitted bands), even 6, and odd 3 all normalize to 3L+3W.
    expect(resolveWebMcpOptionBBands({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(6);
    expect(
      resolveWebMcpOptionBBands({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(1);
    expect(resolveWebMcpOptionBBands({ ends: 'rim', generator: 'oneill-banded-v1' })).toBe(1);
    const defaultedWin = classifyWebMcpHabitatStrip(
      { ends: 'caps', generator: 'oneill-banded-v1', circumferenceM: 20_480 },
      { ts0: 0, s: 4_500, u: 0, h: 10 },
    );
    expect(defaultedWin.stripStatus).toBe('window');
    expect(defaultedWin.windowPairCount).toBe(3);

    expect(listWorldGenerators().length).toBeGreaterThanOrEqual(24);

    // 2. Passive doc -> win WeakSet-deduped M3-M6 liveActivity readout via arcward_get_environment_telemetry.
    const docListeners = new Map<string, Set<(ev: Event) => void>>();
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    const ringChangeCbs: ((u: AppRingUpdate) => void)[] = [];
    const addL = (m: Map<string, Set<(ev: Event) => void>>, t: string, fn: (ev: Event) => void) => {
      let s = m.get(t);
      if (!s) {
        s = new Set();
        m.set(t, s);
      }
      s.add(fn);
    };
    const stubDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      activeElement: null,
      addEventListener: (t: string, fn: (ev: Event) => void) => addL(docListeners, t, fn),
      removeEventListener: (t: string, fn: (ev: Event) => void) => docListeners.get(t)?.delete(fn),
      dispatchEvent: () => true,
      querySelector: () => null,
    };
    const stubWin = {
      addEventListener: (t: string, fn: (ev: Event) => void) => addL(winListeners, t, fn),
      removeEventListener: (t: string, fn: (ev: Event) => void) => winListeners.get(t)?.delete(fn),
    };
    const { app } = makeFakeApp('amber-hollow');
    (app as { onRingChange?: (cb: (u: AppRingUpdate) => void) => () => void }).onRingChange = (
      cb,
    ) => {
      ringChangeCbs.push(cb);
      return () => {};
    };

    let clockMs = 1_000;
    const ctrl = attachWebMcp(app, {
      doc: stubDoc as unknown as Document,
      win: stubWin as unknown as Window,
      now: () => clockMs,
    });
    expect(ctrl.tools.length).toBe(21);

    const emitDoc = (type: string, detail: unknown) => {
      const ev = { type, detail } as unknown as Event;
      for (const fn of docListeners.get(type) ?? []) fn(ev);
      for (const fn of winListeners.get(type) ?? []) fn(ev); // same Event -> WeakSet dedup
    };
    emitDoc(WEBMCP_BUILDING_ENCLOSURE_EVENT, {
      enclosed: true,
      hearthLit: true,
      pressurized: false,
      enclosure: 0.85,
    });
    emitDoc(WEBMCP_CRAFT_ENVELOPE_EVENT, {
      regime: 'orbital-handoff',
      altitudeM: 48_200,
      rcsAuthority: 0.95,
      orbitalHandoffReady: true,
      overOptionBWindow: false,
    });
    emitDoc(WEBMCP_TRANSIT_RIDE_EVENT, {
      active: true,
      ride: { phase: 'tube-cruise', toName: 'North Hub', speedKms: 4.5 },
    });
    emitDoc(WEBMCP_DIG_SALVAGE_EVENT, {
      stratum: 'builder-alloy',
      excavatedVolumeM3: 1.25,
      depthBelowSurfaceM: 4.2,
    });
    emitDoc(WEBMCP_SYSTEM_SPACE_EVENT, {
      active: true,
      launchArcProgress: 0.6,
      gateApproach01: 0.4,
      mirrorDeploy: 1,
    });
    emitDoc(WEBMCP_SHARED_WORLD_SYNC_EVENT, {
      sharedMode: true,
      ringKey: 'amber-hollow',
      activeRegions: [
        { rs: 0, ru: 0 },
        { rs: 1, ru: 0 },
      ],
      handoffCount: 2,
      rejectedCount: 1,
      evictedCount: 1,
      online: true,
    });

    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const telRes = await ctrl.invoke('arcward_get_environment_telemetry');
    expect(telRes.isError).toBeUndefined();
    const tel = telRes.structuredContent as WebMcpEnvironmentTelemetryResponse;
    expect(tel.liveActivity?.shelter).toEqual({
      enclosed: true,
      hearthLit: true,
      pressurized: false,
      enclosure: 0.85,
    });
    expect(tel.liveActivity?.flight?.regime).toBe('orbital-handoff');
    expect(tel.liveActivity?.flight?.orbitalHandoffReady).toBe(true);
    expect(tel.liveActivity?.transit).toEqual({
      phase: 'tube-cruise',
      toName: 'North Hub',
      speedKms: 4.5,
    });
    expect(tel.liveActivity?.digging).toEqual({
      stratum: 'builder-alloy',
      excavatedVolumeM3: 1.25,
      depthBelowSurfaceM: 4.2,
    });
    expect(tel.liveActivity?.systemSpace?.active).toBe(true);
    expect(tel.liveActivity?.sharedWorld).toEqual({
      sharedMode: true,
      ringKey: 'amber-hollow',
      activeRegionCount: 2,
      handoffCount: 2,
      rollbackCount: 1,
      online: true,
    });

    // Ring change clears liveActivity cleanly.
    for (const cb of ringChangeCbs) cb({ spec: app.spec } as unknown as AppRingUpdate);
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const afterRing = (await ctrl.invoke('arcward_get_environment_telemetry'))
      .structuredContent as WebMcpEnvironmentTelemetryResponse;
    expect(afterRing.liveActivity?.shelter).toBeNull();
    expect(afterRing.liveActivity?.flight).toBeNull();
    expect(afterRing.liveActivity?.transit).toBeNull();
    expect(afterRing.liveActivity?.digging).toBeNull();
    expect(afterRing.liveActivity?.systemSpace).toBeNull();
    expect(afterRing.liveActivity?.sharedWorld).toBeNull();

    // 3. Hotkey guard enforces IME 229 & body.aw-clean; CSS enforces 4-selector Clean View + forced-colors :disabled without !important.
    const bodyCleanDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      activeElement: null,
      querySelector: () => null,
    } as unknown as Document;
    expect(
      shouldIgnoreWebMcpHotkey(
        { code: 'KeyM', altKey: true, shiftKey: true, keyCode: 77 } as unknown as KeyboardEvent,
        bodyCleanDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreWebMcpHotkey(
        { code: 'KeyM', altKey: true, shiftKey: true, keyCode: 229 } as unknown as KeyboardEvent,
        stubDoc as unknown as Document,
      ),
    ).toBe(true);

    expect(WEBMCP_CSS).not.toContain('!important');
    expect(WEBMCP_CSS).toContain('html.aw-clean .aw-webmcp-pill');
    expect(WEBMCP_CSS).toContain('body.aw-clean .aw-webmcp-pill');
    expect(WEBMCP_CSS).toContain('.aw-webmcp-pill__btn:hover:not(:disabled)');
    expect(WEBMCP_CSS).toContain('.aw-webmcp-pill__btn:disabled');
    expect(WEBMCP_CSS).toContain('color: GrayText;');

    // stop() detaches every passive listener from both doc and win.
    ctrl.stop();
    expect(docListeners.get(WEBMCP_WEATHER_EVENT)?.size ?? 0).toBe(0);
    expect(winListeners.get(WEBMCP_WEATHER_EVENT)?.size ?? 0).toBe(0);
    for (const evName of WEBMCP_LIVE_ACTIVITY_EVENTS) {
      expect(docListeners.get(evName)?.size ?? 0).toBe(0);
      expect(winListeners.get(evName)?.size ?? 0).toBe(0);
    }
  });

  it('v10 covers 26/26 curated WASM generators + 27+ fallback, fixes defaulted Option B strip normalization, parses /health safely, and exposes arcward_get_session_capabilities', async () => {
    // 1. 100% (26/26) curated coverage of all live registered generators + prototype-safe + 27+ fallback.
    const registered = listWorldGenerators();
    expect(registered.length).toBeGreaterThanOrEqual(26);
    expect(lineageKeys(CURATED_WEBMCP_GENERATOR_PROFILES).length).toBe(27);
    for (const g of registered) {
      expect(hasCuratedWebMcpGeneratorProfile(g.id)).toBe(true);
      const prof = resolveWebMcpGeneratorProfile(g.id);
      expect(prof.curated).toBe(true);
      expect(prof.wasmAccelerated).toBe(true);
      expect(prof.recommendedRenderFlags.length).toBeGreaterThanOrEqual(2);
    }
    expect(hasCuratedWebMcpGeneratorProfile('bioluminescent-fjords-v1')).toBe(true);
    expect(hasCuratedWebMcpGeneratorProfile('redwood-calderas-v1')).toBe(true);
    expect(hasCuratedWebMcpGeneratorProfile('toString')).toBe(false);
    expect(hasCuratedWebMcpGeneratorProfile('__proto__')).toBe(false);

    const custom27 = resolveWebMcpGeneratorProfile('custom-ring-27-v1');
    expect(custom27.curated).toBe(false);
    expect(custom27.wasmAccelerated).toBe(false);
    expect(custom27.archetype).toBe('custom-worldgen');
    expect(custom27.recommendedRenderFlags).toEqual(['living-explore']);

    // 2. normalizeOptionBStrips honors defaulted oneill-banded-v1 (omitted bands) -> 3L+3W.
    expect(normalizeOptionBStrips({ ends: 'caps', generator: 'oneill-banded-v1' })).toEqual({
      stripCount: 6,
      landStripCount: 3,
      windowStripCount: 3,
    });
    expect(
      normalizeOptionBStrips({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toEqual({ stripCount: 1, landStripCount: 1, windowStripCount: 0 });

    // 3. Hosted GET /health strict parser & non-throwing fetch helper.
    const validHealth = parseHostedHealthResponse({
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
    });
    expect(validHealth?.shortCommit).toBe('ecdebb60');
    expect(validHealth?.commitUrl).toContain('github.com/PaulKinlan/ring-world/commit/');
    expect(
      parseHostedHealthResponse({
        ok: true,
        status: 'ok',
        commitUrl: 'javascript:alert(1)',
      })?.commitUrl,
    ).toBeNull();
    expect(parseHostedHealthResponse({ ok: 'nope' })).toBeNull();

    const offlineHealth = await fetchHostedHealth({
      origin: 'https://arcward.app',
      fetchFn: (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    });
    expect(offlineHealth).toEqual({ available: false, health: null, reason: 'network-error' });

    // 4. 21st read-only WebMCP tool `arcward_get_session_capabilities` with bare-/ DOM + /health.
    const defaultedOneillSpec: RingSpec = {
      ...ringSpecFromName('island-three', cylinderPresets.islandThree).spec,
      ends: 'caps',
      bands: undefined,
      generator: 'oneill-banded-v1',
      circumferenceM: 20_480,
    };
    const { app } = makeFakeApp('island-three', {
      specOverride: defaultedOneillSpec,
      initialPos: { ts0: 0, s: 1_000, u: 0, h: 42 },
    });

    const queryMap: Record<string, { getAttribute: (k: string) => string | null }> = {
      '[data-aw-launcher="flight-autopilot"]': {
        getAttribute: (k) => (k === 'aria-pressed' ? 'true' : null),
      },
      '[data-aw-launcher="craft"]': {
        getAttribute: () => null,
      },
      '.aw-p-share, .aw-share-bar, [data-aw-share-bar]': { getAttribute: () => null },
      '.aw-share-photo, [data-role="share-screenshot"], [data-aw-share-action="screenshot"]': {
        getAttribute: () => null,
      },
      '.aw-share-live, [data-role="share-live"], [data-aw-share-action="live"]': {
        getAttribute: (k) => (k === 'aria-pressed' ? 'true' : null),
      },
    };
    const stubDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      activeElement: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      querySelector: (sel: string) => queryMap[sel] ?? null,
    } as unknown as Document;
    const stubWin = {
      location: {
        origin: 'https://arcward.app',
        pathname: '/w/island-three/kalo/-2.5,1',
        search: '?gen=oneill-banded-v1&flags=webmcp,live-presence',
      },
      navigator: { share: () => Promise.resolve() },
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as Window;

    let fetchCalls = 0;
    const mockFetch = (async () => {
      fetchCalls += 1;
      return {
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
      };
    }) as unknown as typeof fetch;

    let clockMs = 1_000;
    const ctrl = attachWebMcp(app, {
      doc: stubDoc,
      win: stubWin,
      fetchFn: mockFetch,
      now: () => clockMs,
    });
    expect(ctrl.tools.length).toBe(21);

    // Default call stays 100% network-free (`includeHealth: false`).
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const resNoHealth = await ctrl.invoke('arcward_get_session_capabilities');
    expect(resNoHealth.isError).toBeUndefined();
    expect(fetchCalls).toBe(0);
    const capNoHealth = resNoHealth.structuredContent as WebMcpSessionCapabilitiesResponse;
    expect(capNoHealth.hostedHealth.reason).toBe('not-requested');
    expect(capNoHealth.worldgen.registeredGeneratorsCount).toBeGreaterThanOrEqual(26);
    expect(capNoHealth.worldgen.allRegisteredCurated).toBe(true);
    expect(capNoHealth.worldgen.activeGenerator.id).toBe('oneill-banded-v1');
    expect(capNoHealth.optionB.isOptionB).toBe(true);
    expect(capNoHealth.optionB.bands).toBe(6);
    expect(capNoHealth.optionB.landStripCount).toBe(3);
    expect(capNoHealth.optionB.windowStripCount).toBe(3);
    expect(capNoHealth.optionB.stripStatus).toBe('land');
    expect(capNoHealth.traversal.autopilotActive).toBe(true);
    expect(capNoHealth.share.sharedWorldMode).toBe(true);
    expect(capNoHealth.share.barMounted).toBe(true);
    expect(capNoHealth.share.screenshotControlMounted).toBe(true);
    expect(capNoHealth.share.liveActive).toBe(true);
    expect(capNoHealth.share.canNativeShare).toBe(true);
    expect(capNoHealth.activeFlags).toEqual(['live-presence', 'webmcp']);

    // Explicit `includeHealth: true` fetches same-origin `/health` cleanly.
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const resWithHealth = await ctrl.invoke('arcward_get_session_capabilities', {
      includeHealth: true,
    });
    expect(resWithHealth.isError).toBeUndefined();
    expect(fetchCalls).toBe(1);
    const capWithHealth = resWithHealth.structuredContent as WebMcpSessionCapabilitiesResponse;
    expect(capWithHealth.hostedHealth.available).toBe(true);
    expect(capWithHealth.hostedHealth.health?.shortCommit).toBe('ecdebb60');

    ctrl.stop();
  });

  it('#2762: arcward_plan_route decomposes absolute targetS, keeps avoidWindowStrips on starting land strip past midpoint, and flags cross-strip jumps as fly', async () => {
    const baseBanded = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    const bandedSpec: RingSpec = {
      ...baseBanded,
      circumferenceM: 24_576, // 6 * 4096 -> strips of 4,096 m: [0,4096)=land0, [4096,8192)=window1
      bands: 6,
    };
    const { app, setPos } = makeFakeApp('island-three-banded', {
      specOverride: bandedSpec,
      initialPos: { ts0: 10, s: 0, u: 0, h: 10 }, // absS = 640 m (origin.ts0 !== 0)
    });
    const dom = makeStubDom();
    let clockMs = 30_000;
    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      modelContext: null,
      now: () => clockMs,
    });

    // 1. targetS must be treated as absolute s from ring origin even when origin.ts0 !== 0.
    const absTargetRes = await ctrl.invoke('arcward_plan_route', {
      targetS: 1_280,
      targetU: 0,
      steps: 4,
    });
    expect(absTargetRes.isError).toBeUndefined();
    const absTargetRoute = absTargetRes.structuredContent as WebMcpPlanRouteResponse;
    expect(absTargetRoute.totalDistanceM).toBeCloseTo(640, 0);
    const lastWp = absTargetRoute.waypoints[absTargetRoute.waypoints.length - 1];
    expect(lastWp).toBeDefined();
    if (!lastWp) return;
    expect(absS(lastWp.pos)).toBeCloseTo(1_280, 1);
    expect(absTargetRoute.habitat.stripStatus).toBe('land');
    expect(absTargetRoute.habitat.stripIndex).toBe(0);

    // 2. avoidWindowStrips: true with targetS past window strip midpoint (6,500 m > 6,144 m) clamps back onto strip #0.
    setPos({ ts0: 0, s: 3_000, u: 0, h: 10 });
    clockMs += WEBMCP_OBSERVE_MIN_INTERVAL_MS;
    const pastMidRes = await ctrl.invoke('arcward_plan_route', {
      targetS: 6_500,
      targetU: 100,
      steps: 8,
      avoidWindowStrips: true,
    });
    expect(pastMidRes.isError).toBeUndefined();
    const pastMidRoute = pastMidRes.structuredContent as WebMcpPlanRouteResponse;
    expect(pastMidRoute.reroutedAroundWindowStrip).toBe(true);
    expect(pastMidRoute.habitat.stripStatus).toBe('land');
    expect(pastMidRoute.habitat.stripIndex).toBe(0);
    expect(pastMidRoute.waypoints.every((w) => w.stripStatus === 'land')).toBe(true);
    expect(pastMidRoute.waypoints.every((w) => absS(w.pos) < 4_096)).toBe(true);

    // 3. Cross-strip jump where every sampled waypoint happens to land on even land strips (0 -> 2 -> 4 -> 6 -> 8).
    const narrowSpec: RingSpec = {
      ...bandedSpec,
      circumferenceM: 12_288, // 3 * 4096
      bands: 12, // 12 strips * 1,024 m on 12,288 m circumference -> even strips every 2,048 m
    };
    const { app: narrowApp } = makeFakeApp('island-three-banded', {
      specOverride: narrowSpec,
      initialPos: { ts0: 0, s: 512, u: 0, h: 10 },
    });
    const narrowDom = makeStubDom();
    const narrowCtrl = attachWebMcp(narrowApp, {
      doc: narrowDom.doc as unknown as Document,
      win: narrowDom.win as unknown as Window,
      modelContext: null,
      now: () => 40_000,
    });
    const jumpRes = await narrowCtrl.invoke('arcward_plan_route', {
      bearingDeg: 0,
      distM: 8_192,
      steps: 4,
    });
    expect(jumpRes.isError).toBeUndefined();
    const jumpRoute = jumpRes.structuredContent as WebMcpPlanRouteResponse;
    expect(jumpRoute.waypoints.every((w) => w.stripStatus === 'land')).toBe(true);
    expect(jumpRoute.recommendedMode).toBe('fly');
    expect(jumpRoute.warnings.some((w) => w.code === 'window_strip')).toBe(true);

    narrowCtrl.stop();
    ctrl.stop();
  });

  it('hardens explicit Option A bands<2, non-finite nav inputs, health proto/control/origin guards, repeated flags & throwing view readers (v11)', async () => {
    // 1. Explicit Option A bands < 2 (including bands: 0 / 0.5) on oneill-banded-v1 must stay Option A (1),
    // while omitted/NaN bands on ends:'caps' + oneill-banded-v1 resolves to 6 (3L+3W).
    expect(
      resolveWebMcpOptionBBands({ ends: 'caps', bands: 0, generator: 'oneill-banded-v1' }),
    ).toBe(1);
    expect(
      resolveWebMcpOptionBBands({ ends: 'caps', bands: 0.5, generator: 'oneill-banded-v1' }),
    ).toBe(1);
    expect(
      resolveWebMcpOptionBBands({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(1);
    expect(
      resolveWebMcpOptionBBands({
        ends: 'caps',
        bands: Number.NaN,
        generator: ' ONEILL-BANDED-V1 ',
      }),
    ).toBe(6);

    // 2. planWebMcpHabitatNavigation rejects non-finite s / u / altitudeM cleanly and isolates throwing sampleGroundH.
    const bandedSpec: RingSpec = {
      ...ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec,
      ends: 'caps',
      bands: 6,
    };
    const originPos: RingPos = { ts0: 0, s: 100, u: 0, h: 10 };
    expect(planWebMcpHabitatNavigation(bandedSpec, originPos, { s: Number.NaN }).ok).toBe(false);
    expect(
      planWebMcpHabitatNavigation(bandedSpec, originPos, { u: Number.POSITIVE_INFINITY }).ok,
    ).toBe(false);
    expect(planWebMcpHabitatNavigation(bandedSpec, originPos, { altitudeM: Number.NaN }).ok).toBe(
      false,
    );
    const throwingGround = planWebMcpHabitatNavigation(
      bandedSpec,
      originPos,
      { s: 500, mode: 'walk' },
      () => {
        throw new Error('terrain boom');
      },
    );
    expect(throwingGround.ok).toBe(true);
    if (throwingGround.ok) {
      expect(Number.isFinite(throwingGround.result.h)).toBe(true);
    }

    // 3. parseHostedHealthResponse enforces Object.hasOwn & strips C0/DEL control bytes;
    // fetchHostedHealth rejects non-http(s) origins instead of silently falling back to '/health'.
    expect(parseHostedHealthResponse(Object.create({ ok: true, status: 'ok' }))).toBeNull();
    const cleaned = parseHostedHealthResponse({
      ok: true,
      status: 'ok',
      env: 'prod\ninjected',
      branch: 'main\u001b[31m',
      shortCommit: 'ecdebb60',
    });
    expect(cleaned?.env).toBe('prod injected');
    expect(cleaned?.env).not.toContain('\n');
    expect(
      Array.from(cleaned?.branch ?? '').some((ch) => {
        const code = ch.charCodeAt(0);
        return code < 0x20 || code === 0x7f;
      }),
    ).toBe(false);

    let fetched = 0;
    const badProtoHealth = await fetchHostedHealth({
      origin: 'javascript:alert(1)',
      fetchFn: async () => {
        fetched++;
        return new Response('{}');
      },
    });
    expect(badProtoHealth).toEqual({ available: false, health: null, reason: 'invalid-origin' });
    expect(fetched).toBe(0);

    // 4. buildWebMcpDetailedWorldCatalog & inspectWebMcpSessionCapabilities isolate throwing view readers
    // and parse repeated ?flags= query params via getAll('flags').
    const throwingApp = {
      spec: bandedSpec,
      address: { ring: 'island-three-banded', overrides: {}, flags: [] },
      readLiveView: () => {
        throw new Error('live boom');
      },
      readCurrentView: () => {
        throw new Error('current boom');
      },
    } as unknown as App;
    expect(() => buildWebMcpDetailedWorldCatalog(throwingApp)).not.toThrow();
    const caps = await inspectWebMcpSessionCapabilities({
      app: throwingApp,
      win: {
        location: {
          pathname: '/w/island-three-banded',
          search: '?flags=webmcp&flags=live-presence,shared-edits',
          origin: 'https://arcward.app',
        },
      } as unknown as Window,
    });
    expect(caps.activeFlags).toEqual(['live-presence', 'shared-edits', 'webmcp']);
    expect(caps.optionB.isOptionB).toBe(true);

    // 5. safeWebMcpAbsS guards NaN ts0 & s=1e308; telemetry & weather parsers enforce Object.hasOwn & C1 stripping;
    // shouldIgnoreWebMcpHotkey walks full composedPath & checks .aw-clean; WEBMCP_CSS includes 100dvw & .aw-ui.aw-clean.
    const extremeAbs = safeWebMcpAbsS({ ts0: Number.NaN, s: 1e308, u: 0, h: 0 }, 20_480);
    expect(Number.isFinite(extremeAbs)).toBe(true);
    expect(Object.is(extremeAbs, -0)).toBe(false);

    const tracker = createWebMcpLiveActivityTracker();
    tracker.applyEvent(WEBMCP_BUILDING_ENCLOSURE_EVENT, Object.create({ enclosed: true }));
    expect(tracker.snapshot().shelter).toBeNull();
    expect(parseWebMcpWeatherSnapshot(Object.create({ severity: 'warning' }))).toBeNull();
    expect(parseWebMcpWeatherSnapshot([] as unknown as Record<string, unknown>)).toBeNull();
    const cleanedWeather = parseWebMcpWeatherSnapshot({
      severity: 'watch\u0085storm',
      forecastSummary: 'Gusts\u009bcoming',
    });
    expect(cleanedWeather?.severity).toBe('watch storm');
    expect(cleanedWeather?.forecastSummary).toBe('Gusts coming');

    expect(
      shouldIgnoreWebMcpHotkey(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyM',
          composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'INPUT', type: 'text' }],
        } as unknown as KeyboardEvent,
        {
          activeElement: null,
          querySelector: () => null,
          documentElement: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreWebMcpHotkey(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyM',
        } as unknown as KeyboardEvent,
        {
          activeElement: null,
          querySelector: (sel: string) => (sel === '.aw-clean' ? ({} as Element) : null),
          documentElement: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(true);
    expect(WEBMCP_CSS).toContain('100dvw');
    expect(WEBMCP_CSS).toContain('.aw-ui.aw-clean');
    expect(
      previewWebMcpWorldGenerator(
        null as unknown as Parameters<typeof previewWebMcpWorldGenerator>[0],
      ).ok,
    ).toBe(false);
  });

  it('aligns resolveBrowserModelContext with Chrome document.modelContext preference and async registerTool handles (#4801)', async () => {
    const docCtx: ModelContextLike = { registerTool: () => () => {} };
    const navCtx: ModelContextLike = { registerTool: () => () => {} };

    // Prefers document.modelContext over navigator.modelContext when both exist.
    expect(
      resolveBrowserModelContext({ modelContext: docCtx } as unknown as Document, {
        modelContext: navCtx,
      }),
    ).toBe(docCtx);

    // Falls back to legacy navigator.modelContext when document.modelContext is absent or invalid.
    expect(
      resolveBrowserModelContext({ modelContext: {} } as unknown as Document, {
        modelContext: navCtx,
      }),
    ).toBe(navCtx);
    expect(resolveBrowserModelContext(null, { modelContext: navCtx })).toBe(navCtx);
    expect(resolveBrowserModelContext(null, null)).toBeNull();

    // Attaches via doc.modelContext and awaits async Chrome 151+ Promise registerTool cleanup cleanly.
    const { app } = makeFakeApp('amber-hollow');
    const dom = makeStubDom();
    let unregistered = 0;
    const asyncDocMc: ModelContextLike = {
      registerTool() {
        return Promise.resolve(() => {
          unregistered += 1;
        });
      },
    };
    (dom.doc as unknown as Record<string, unknown>).modelContext = asyncDocMc;

    const ctrl = attachWebMcp(app, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
    });
    expect(ctrl.registeredWithBrowser).toBe(true);
    await Promise.resolve();
    ctrl.stop();
    expect(unregistered).toBe(ctrl.tools.length);
  });

  it('preserves non-Island-Three cylinder geometry and canonical cylinder= launch URLs in compareWebMcpGenerators (#5370)', () => {
    const openSpec = ringSpecFromName('amber-hollow').spec;
    const ramaSpec = ringSpecFromName('rama', cylinderPresets.rama).spec;
    const topoSpec = ringSpecFromName('topopolis', cylinderPresets.topopolis).spec;

    // 1. Active rama cylinder preserves Deep Cylinder geometry & cylinder=deep-cylinder (not Island Three)
    const activeRama = compareWebMcpGenerators(
      { generators: ['oneill-habitat-v1', 'alpine-fjord-v1'] },
      ramaSpec,
      'rama',
    );
    expect(activeRama.ok).toBe(true);
    if (activeRama.ok) {
      expect(activeRama.result.ringKey).toBe('rama');
      for (const item of activeRama.result.comparisons) {
        expect(item.ends).toBe('caps');
        expect(item.bands).toBe(1);
        const url = new URL(item.launchUrl);
        expect(url.searchParams.get('ends')).toBe('caps');
        expect(url.searchParams.get('cylinder')).toBe('deep-cylinder');
        expect(url.searchParams.get('bands')).toBeNull();
      }
    }

    // 2. Active topopolis preserves Topopolis geometry & cylinder=topopolis
    const activeTopo = compareWebMcpGenerators(
      { generators: ['topopolis-v1'] },
      topoSpec,
      'topopolis',
    );
    expect(activeTopo.ok).toBe(true);
    if (activeTopo.ok) {
      const item = activeTopo.result.comparisons[0];
      expect(item).toBeDefined();
      if (item) {
        expect(item.ends).toBe('caps');
        // Verify sampling occurred on Topopolis (500 km width / 557 km circ), not Island Three (32 km / 20.5 km)
        expect(Math.abs(item.safePos.u) > 12_000 || item.safePos.ts0 > 320).toBe(true);
        const url = new URL(item.launchUrl);
        expect(url.searchParams.get('cylinder')).toBe('topopolis');
        expect(url.searchParams.get('gen')).toBe('topopolis-v1');
        expect(url.searchParams.get('bands')).toBeNull();
      }
    }

    // 3. Explicit cylinder preset ringKey from an open ring resolves its preset geometry & cylinder= param
    const presetCases = [
      {
        ringKey: 'closed-cylinder',
        generator: 'oneill-habitat-v1',
        expectedCylinder: 'closed-cylinder',
        expectedBandsParam: null,
      },
      {
        ringKey: 'island-three',
        generator: 'oneill-habitat-v1',
        expectedCylinder: 'closed-cylinder',
        expectedBandsParam: null,
      },
      {
        ringKey: 'banded-cylinder',
        generator: 'oneill-banded-v1',
        expectedCylinder: 'banded-cylinder',
        expectedBandsParam: '6',
      },
      {
        ringKey: 'island-three-banded',
        generator: 'oneill-banded-v1',
        expectedCylinder: 'banded-cylinder',
        expectedBandsParam: '6',
      },
      {
        ringKey: 'deep-cylinder',
        generator: 'oneill-habitat-v1',
        expectedCylinder: 'deep-cylinder',
        expectedBandsParam: null,
      },
      {
        ringKey: 'rama',
        generator: 'oneill-habitat-v1',
        expectedCylinder: 'deep-cylinder',
        expectedBandsParam: null,
      },
      {
        ringKey: 'topopolis',
        generator: 'topopolis-v1',
        expectedCylinder: 'topopolis',
        expectedBandsParam: null,
      },
      {
        ringKey: 'heavens-river',
        generator: 'topopolis-v1',
        expectedCylinder: 'topopolis',
        expectedBandsParam: null,
      },
    ] as const;

    for (const c of presetCases) {
      const out = compareWebMcpGenerators(
        { ringKey: c.ringKey, generators: [c.generator] },
        openSpec,
        'amber-hollow',
      );
      expect(out.ok, c.ringKey).toBe(true);
      if (out.ok) {
        const item = out.result.comparisons[0];
        expect(item?.ends, c.ringKey).toBe('caps');
        const url = new URL(item?.launchUrl ?? '');
        expect(url.searchParams.get('cylinder'), c.ringKey).toBe(c.expectedCylinder);
        expect(url.searchParams.get('bands'), c.ringKey).toBe(c.expectedBandsParam);
      }
    }

    // 4. Explicit rama with bands: 6 emits cylinder=deep-cylinder & bands=6, and differs from Island Three geometry
    const ramaBanded = compareWebMcpGenerators(
      { ringKey: 'rama', generators: ['oneill-banded-v1'], ends: 'caps', bands: 6 },
      openSpec,
      'amber-hollow',
    );
    const islandBanded = compareWebMcpGenerators(
      { ringKey: 'island-three-banded', generators: ['oneill-banded-v1'], ends: 'caps', bands: 6 },
      openSpec,
      'amber-hollow',
    );
    expect(ramaBanded.ok).toBe(true);
    expect(islandBanded.ok).toBe(true);
    if (ramaBanded.ok && islandBanded.ok) {
      const rItem = ramaBanded.result.comparisons[0];
      const iItem = islandBanded.result.comparisons[0];
      expect(rItem).toBeDefined();
      expect(iItem).toBeDefined();
      if (rItem && iItem) {
        const url = new URL(rItem.launchUrl);
        expect(url.searchParams.get('cylinder')).toBe('deep-cylinder');
        expect(url.searchParams.get('bands')).toBe('6');
        expect(rItem.safePos).not.toEqual(iItem.safePos);
      }
    }

    // 5. Custom ringKey with topopolis-v1 uses Topopolis preset (not Island Three) & cylinder=topopolis
    const customTopo = compareWebMcpGenerators(
      { ringKey: 'custom-loop', generators: ['topopolis-v1'], ends: 'caps' },
      openSpec,
      'amber-hollow',
    );
    expect(customTopo.ok).toBe(true);
    if (customTopo.ok) {
      const item = customTopo.result.comparisons[0];
      expect(item).toBeDefined();
      if (item) {
        const url = new URL(item.launchUrl);
        expect(url.searchParams.get('cylinder')).toBe('topopolis');
        expect(url.searchParams.get('gen')).toBe('topopolis-v1');
      }
    }

    // 6. Custom active ring key with rama activeSpec preserves activeSpec geometry & cylinder=deep-cylinder
    const customActiveDeep = compareWebMcpGenerators(
      { generators: ['oneill-habitat-v1'] },
      ramaSpec,
      'my-deep-habitat',
    );
    expect(customActiveDeep.ok).toBe(true);
    if (customActiveDeep.ok) {
      const item = customActiveDeep.result.comparisons[0];
      expect(item).toBeDefined();
      if (item) {
        expect(item.ends).toBe('caps');
        const url = new URL(item.launchUrl);
        expect(url.searchParams.get('cylinder')).toBe('deep-cylinder');
        expect(url.searchParams.get('bands')).toBeNull();
      }
    }
  });

  it('uses discoverCoreSystems + thermalsSystem synchronously without eager discoverSystems (#6309)', async () => {
    const { createShadowWorldCache } = await import('./shadow-world.ts');
    const cache = createShadowWorldCache();
    const { app } = makeFakeApp('amber-hollow');

    const synced = cache.sync(app);
    expect(synced).not.toBeNull();
    expect(synced?.systems.map((s) => s.name)).toEqual([
      'clock',
      'water',
      'fly',
      'player',
      'craft',
      'thermals',
    ]);
  });

  it('uses active cylinder-light-sources clock in buildWebMcpEnvironmentTelemetry (#6271)', () => {
    const bandedSpec = buildOneillCylinderRingSpec(
      ringSpecFromName('glasshouse', {}).spec,
      'banded-cylinder',
    );
    const pos = fromAbsS(bandedSpec.circumferenceM / 12, bandedSpec.circumferenceM, 0, 10);
    const sAbs = absS(pos);
    const sourceNoonS = frameTimeForDayFraction(bandedSpec, sAbs, 0.5, true);
    expect(
      Math.abs(frameDayFractionAt(bandedSpec, sAbs, sourceNoonS, false) - 0.5),
    ).toBeGreaterThan(0.05);

    const flags = ['oneill-cylinder', CYLINDER_LIGHT_SOURCES_FLAG, WEBMCP_FLAG];
    const telemetry = buildWebMcpEnvironmentTelemetry(
      {
        spec: bandedSpec,
        flags,
        address: { ring: 'glasshouse', overrides: {}, flags, t: 0.5 },
        readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
        readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: sourceNoonS, mode: 'fly' }),
      } as unknown as App,
      null,
    );
    expect(telemetry?.solar.dayFraction).toBeCloseTo(0.5, 3);
    expect(telemetry?.solar.phase).toBe('day');
    expect(telemetry?.solar.daylight).toBeCloseTo(1, 3);
  });
});
