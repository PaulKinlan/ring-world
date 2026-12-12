// Deterministic Node tests for Track D Slice 2C (`?flags=glass-hud`, Options toggle, lazy bridge
// discovery, and `packages/render` `glass-hud/pass.ts`, #5378).
import { PASS_METADATA } from '@arcward/render';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import defaultGlassHudPassFactory, {
  GLASS_HUD_FLAG as RENDER_GLASS_HUD_FLAG,
  flag as renderPassFlag,
} from '../../../../packages/render/src/glass-hud/pass.ts';
import type { App } from '../app.ts';
import { RENDER_PASS_FLAGS } from '../flag-hub/render-pass-flags.ts';
import flag, { GLASS_HUD_FLAG } from '../flags/glass-hud.ts';
import glassHudSource from '../flags/glass-hud.ts?raw';
import {
  composeLazyRenderWorkerBridges,
  PORT_FLAG_TO_BRIDGE_PATH,
  resolveBridgePathForPortMessage,
} from '../workers/render-bridges-lazy.ts';
import { attachGlassHud } from './boot.ts';
import {
  attachGlassHudOptionsToggle,
  buildGlassHudToggleUrl,
  mountGlassHudOptionsSection,
} from './options-toggle.ts';
import { GLASS_HUD_PORT_FLAG } from './render-bridge.ts';

afterEach(async () => {
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Track D Slice 2C: ?flags=glass-hud wiring & Options toggle (#5378)', () => {
  it('registers ?flags=glass-hud as opt-in (#5378), wires render pass metadata, and keeps cold boot zero-bloat', () => {
    expect(GLASS_HUD_FLAG).toBe('glass-hud');
    expect(RENDER_GLASS_HUD_FLAG).toBe('glass-hud');
    expect(renderPassFlag).toBe('glass-hud');
    expect(defaultGlassHudPassFactory().name).toBe('glass-hud');
    expect(flag.name).toBe('glass-hud');
    expect(flag.stage).toBe('opt-in');
    expect(flag.ownerIssue).toBe(5378);
    expect(flag.defaults).toBeUndefined();
    expect(flag.defaultEnabled).toBeUndefined();
    expect(PASS_METADATA['glass-hud']).toEqual({ flag: 'glass-hud' });
    expect(RENDER_PASS_FLAGS).toContainEqual(['glass-hud', 'glass-hud']);
    expect(PORT_FLAG_TO_BRIDGE_PATH[GLASS_HUD_PORT_FLAG]).toBe('../glass-hud/render-bridge.ts');

    // Keep heavy workspace packages lazy on bare `/`.
    expect(glassHudSource).toMatch(/\bimport\(/);
    expect(glassHudSource).not.toMatch(
      /^\s*import\s+(?!type\b)[^;\n]*['"]@arcward\/(render|ui|ringspec)['"]/m,
    );
  });

  it('discovers ../glass-hud/render-bridge.ts lazily on __arcwardGlassHudPort without touching other bridges', async () => {
    const ch = new MessageChannel();
    expect(
      resolveBridgePathForPortMessage(
        { __arcwardGlassHudPort: true, port: ch.port2 },
        { '../glass-hud/render-bridge.ts': async () => ({}) },
      ),
    ).toBe('../glass-hud/render-bridge.ts');

    const loadedPaths: string[] = [];
    const scopeBus = new EventTarget();
    const receivedPayloads: unknown[] = [];
    const hooks = composeLazyRenderWorkerBridges(
      scopeBus as unknown as Parameters<typeof composeLazyRenderWorkerBridges>[0],
      {},
      {
        '../glass-hud/render-bridge.ts': async () => {
          loadedPaths.push('../glass-hud/render-bridge.ts');
          return {
            attachGlassHudRenderBridge: (s: EventTarget, prev = {}) => {
              s.addEventListener('message', (ev) =>
                receivedPayloads.push((ev as MessageEvent).data),
              );
              return prev;
            },
          };
        },
        '../unused-feature/render-bridge.ts': async () => {
          loadedPaths.push('../unused-feature/render-bridge.ts');
          return {};
        },
      },
    );

    expect(loadedPaths).toEqual([]);
    const msg = { __arcwardGlassHudPort: true, port: ch.port2 };
    scopeBus.dispatchEvent(new MessageEvent('message', { data: msg }));
    await vi.dynamicImportSettled();
    await Promise.resolve();
    await Promise.resolve();

    expect(loadedPaths).toEqual(['../glass-hud/render-bridge.ts']);
    expect(receivedPayloads).toEqual([msg]);
    hooks.onRing?.(ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec);
    ch.port1.close();
    ch.port2.close();
  });

  it('builds toggle URLs preserving route, query params, hash, and sibling flags', () => {
    expect(buildGlassHudToggleUrl('https://arcward.app/', true)).toBe('/?flags=glass-hud');
    expect(buildGlassHudToggleUrl('https://arcward.app/r/amber?q=high&t=0.7#vista', true)).toBe(
      '/r/amber?q=high&t=0.7&flags=glass-hud#vista',
    );
    expect(
      buildGlassHudToggleUrl(
        'https://arcward.app/r/amber?flags=transit,no-glass-hud,-glass-hud',
        true,
      ),
    ).toBe('/r/amber?flags=transit%2Cglass-hud');
    expect(
      buildGlassHudToggleUrl('https://arcward.app/r/amber?flags=transit,glass-hud#top', false),
    ).toBe('/r/amber?flags=transit#top');
    expect(buildGlassHudToggleUrl('https://arcward.app/r/amber?flags=glass-hud', false)).toBe(
      '/r/amber',
    );
  });

  it('mounts 1-click Options toggle in dialog.aw-opt-dialog, handles navigation + event cancellation, and cleans up', () => {
    const docBus = new EventTarget();
    const makeEl = (tagName: string) => {
      const bus = new EventTarget();
      const attrs = new Map<string, string>();
      const children: ReturnType<typeof makeEl>[] = [];
      const el = {
        tagName: tagName.toUpperCase(),
        className: '',
        textContent: '',
        type: '',
        dataset: {} as Record<string, string>,
        children,
        parentNode: null as ReturnType<typeof makeEl> | null,
        get nextSibling() {
          if (!el.parentNode) return null;
          const idx = el.parentNode.children.indexOf(el);
          return idx >= 0 ? (el.parentNode.children[idx + 1] ?? null) : null;
        },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        append(...nodes: ReturnType<typeof makeEl>[]) {
          for (const n of nodes) {
            n.parentNode = el;
            children.push(n);
          }
        },
        appendChild(node: ReturnType<typeof makeEl>) {
          node.parentNode = el;
          children.push(node);
          return node;
        },
        insertBefore(node: ReturnType<typeof makeEl>, ref: ReturnType<typeof makeEl> | null) {
          if (!ref) return el.appendChild(node);
          const idx = children.indexOf(ref);
          if (idx < 0) return el.appendChild(node);
          node.parentNode = el;
          children.splice(idx, 0, node);
          return node;
        },
        remove() {
          if (!el.parentNode) return;
          const idx = el.parentNode.children.indexOf(el);
          if (idx >= 0) el.parentNode.children.splice(idx, 1);
          el.parentNode = null;
        },
        querySelectorAll: () => [],
        querySelector: (sel: string): ReturnType<typeof makeEl> | null => {
          for (const c of children) {
            if (sel === '.aw-opt-grid' && c.className.includes('aw-opt-grid')) return c;
            if (
              sel === '[data-opt-section="graphics"]' &&
              c.getAttribute('data-opt-section') === 'graphics'
            ) {
              return c;
            }
            if (
              sel === '[data-opt-section="glass-hud"]' &&
              c.getAttribute('data-opt-section') === 'glass-hud'
            ) {
              return c;
            }
            const nested = c.querySelector(sel);
            if (nested) return nested;
          }
          return null;
        },
        addEventListener: bus.addEventListener.bind(bus),
        removeEventListener: bus.removeEventListener.bind(bus),
        dispatchEvent: bus.dispatchEvent.bind(bus),
      };
      return el;
    };

    const dialog = makeEl('dialog');
    const grid = makeEl('div');
    grid.className = 'aw-opt-grid';
    const graphics = makeEl('section');
    graphics.setAttribute('data-opt-section', 'graphics');
    const audio = makeEl('section');
    audio.setAttribute('data-opt-section', 'audio');
    grid.append(graphics, audio);
    dialog.appendChild(grid);

    const doc = Object.assign(docBus, {
      body: makeEl('body'),
      documentElement: makeEl('html'),
      createElement: (tag: string) => makeEl(tag),
      querySelectorAll: (sel: string) => (sel === 'dialog.aw-opt-dialog' ? [dialog] : []),
    }) as unknown as Document;

    const navigated: string[] = [];
    const detach = attachGlassHudOptionsToggle({
      doc,
      activeFlags: [],
      getHref: () => 'https://arcward.app/r/amber',
      navigate: (u) => navigated.push(u),
      forcedSupported: true,
    });

    // Mounted right after Graphics section inside `.aw-opt-grid`.
    expect(grid.children.map((c) => c.getAttribute('data-opt-section'))).toEqual([
      'graphics',
      'glass-hud',
      'audio',
    ]);
    const section = grid.children[1];
    const btn = section?.children[1]?.children[1];
    const hint = section?.children[2];
    expect(section).toBeDefined();
    expect(btn).toBeDefined();
    expect(hint).toBeDefined();
    if (!section || !btn || !hint) return;
    expect(btn.textContent).toBe('Off');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(hint.textContent).toContain('WebGPU HTML-in-Canvas');

    btn.dispatchEvent(new Event('click'));
    expect(navigated).toEqual(['/r/amber?flags=glass-hud']);

    // Cancelable `arcward:glass-hud-toggle` intercepts navigation cleanly.
    const events: Array<{ enable: boolean; url: string }> = [];
    docBus.addEventListener('arcward:glass-hud-toggle', (ev) => {
      events.push((ev as CustomEvent<{ enable: boolean; url: string }>).detail);
      ev.preventDefault();
    });
    btn.dispatchEvent(new Event('click'));
    expect(events).toEqual([{ enable: true, url: '/r/amber?flags=glass-hud' }]);
    expect(navigated).toHaveLength(1);

    detach();
    expect(grid.children.map((c) => c.getAttribute('data-opt-section'))).toEqual([
      'graphics',
      'audio',
    ]);

    // Direct section sync covers On + DOM fallback messaging.
    const directHost = makeEl('div');
    const sec = mountGlassHudOptionsSection({
      doc,
      host: directHost as unknown as HTMLElement,
      activeFlags: ['glass-hud'],
      forcedSupported: false,
    });
    expect(directHost.children[0]?.children[1]?.children[1]?.textContent).toBe('On');
    expect(directHost.children[0]?.children[2]?.textContent).toContain('DOM fallback');
    sec.stop();
  });

  it('wires attachGlassHud across ring changes and fallback stop lifecycle', () => {
    const firstSpec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const secondSpec = ringSpecFromName('solace', { ringClass: 'small' }).spec;
    let ringListener: ((next: { spec: typeof firstSpec }) => void) | null = null;
    const app = {
      spec: firstSpec,
      onRingChange(cb: (next: { spec: typeof firstSpec }) => void) {
        ringListener = cb;
        return () => {
          ringListener = null;
        };
      },
    } as unknown as Pick<App, 'spec' | 'onRingChange'>;

    const handle = attachGlassHud(app, {
      doc: undefined as unknown as Document,
      forcedUnsupported: true,
    });
    // Node fallback without DOM starts cleanly and tears down without throwing.
    expect(handle.controller.getState().mode).toBe('dom-fallback');
    ringListener?.({ spec: secondSpec });
    expect(ringKey(secondSpec)).not.toBe(ringKey(firstSpec));
    handle.stop();
  });
});
