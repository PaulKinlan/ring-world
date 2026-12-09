// Deterministic unit & integration tests for `?flags=webmcp` (Lens 4 Phase 1B).
// Verifies W3C `navigator.modelContext` registration, all 7 perception/navigation/render tools,
// rate limits, Human Sovereignty Pause / Take Over, `#5106` DOM hygiene, and zero `/` overhead.
import {
  type MainToRender,
  type MainToSim,
  PROTOCOL_VERSION,
  type RenderToMain,
} from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import type { AgentLocalGrid, AgentSurroundings } from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import webMcpFlag, { WEBMCP_FLAG } from '../flags/webmcp.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachWebMcp, shouldIgnoreWebMcpHotkey } from './boot.ts';
import {
  type ModelContextLike,
  WEBMCP_CAPTURE_MIN_INTERVAL_MS,
  WEBMCP_EVENT,
  WEBMCP_OBSERVE_MIN_INTERVAL_MS,
  type WebMcpCapturePayload,
  type WebMcpLocomotionResponse,
  type WebMcpMoveResponse,
  type WebMcpProbeResponse,
  type WebMcpScoutResponse,
  type WebMcpStatusDetail,
  type WebMcpToolDefinition,
} from './types.ts';

function makeFakeApp(ringName = 'amber-hollow') {
  let spec = ringSpecFromName(ringName, { ringClass: 'tuned' }).spec;
  let activeName = ringName;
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
      pos: { ts0: 0, s: 12, u: 4, h: 16 },
      look: [0.2, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 12, u: 4, h: 16 },
      look: [0.2, 0] as const,
      timeS: 43_200,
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
    swapRing(nextName: string) {
      activeName = nextName;
      spec = ringSpecFromName(nextName, { ringClass: 'tuned' }).spec;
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

  it('registers all 7 tools with navigator.modelContext, executes perception/grid/scout/move/locomotion/capture/probe, and tears down cleanly', async () => {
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
    expect(ctrl.tools.length).toBe(7);
    expect(registered.size).toBe(7);
    const webmcpStyle = dom.createdNodes.find((n) => n.tag === 'style');
    expect(webmcpStyle?.textContent).toContain('top: 60px;');
    expect(webmcpStyle?.textContent).toContain('left: 50%;');
    expect(webmcpStyle?.textContent).not.toContain('right: 12px;');

    // 1. observe_surroundings
    const obsRes = await ctrl.invoke('arcward_observe_surroundings', {
      radiusM: 1500,
      maxItems: 8,
    });
    expect(obsRes.isError).toBeUndefined();
    const surr = obsRes.structuredContent as AgentSurroundings;
    expect(surr.version).toBe(1);
    expect(surr.pose.pos.s).toBeCloseTo(12, 3);
    expect(surr.radar.length).toBeLessThanOrEqual(8);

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

    // stop() aborts signals, calls unregisterTool for all 7 tools, removes pill, and rejects calls.
    ctrl.stop();
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(unregistered.length).toBe(7);
    expect(dom.isRemoved).toBe(true);
    const afterStop = await ctrl.invoke('arcward_observe_surroundings');
    expect(afterStop.isError).toBe(true);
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
});
