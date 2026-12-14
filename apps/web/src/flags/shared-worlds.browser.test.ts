// Real Chromium verification for /w/ shared-worlds umbrella flag (#5907, Gap G4):
// - /w/<ring> with no ?flags= enables shared-world-sync, shared-edits, explorer-avatars,
//   shared-directory, and player-reports, mounting the shared HUD pills and wiring the render port.
// - /r/<ring> and / stay completely silent (zero /_/w/ requests, zero shared HUD pills).
// - /w/<ring>?flags=no-shared-worlds turns all four off and makes zero /_/w/ requests.
import { PROTOCOL_VERSION } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkerFactory, WorkerKind } from '../app.ts';
import { type Skeleton, startSkeleton } from '../skeleton/wire.ts';
import explorerAvatarsFlag from './explorer-avatars.ts';
import sharedDirectoryFlag from './shared-directory.ts';
import sharedEditsFlag from './shared-edits.ts';
import sharedWorldSyncFlag from './shared-world-sync.ts';
import sharedWorldsFlag from './shared-worlds.ts';

class FakeWorker extends EventTarget {
  readonly kind: WorkerKind;
  readonly messages: unknown[] = [];

  constructor(kind: WorkerKind) {
    super();
    this.kind = kind;
  }

  emit(data: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }

  postMessage(data: unknown): void {
    this.messages.push(data);
    const m = data as { type?: string };
    if (m.type === 'init' && (this.kind === 'render' || this.kind === 'sim')) {
      queueMicrotask(() => {
        this.emit({
          v: PROTOCOL_VERSION,
          type: 'ready',
          adapter: { vendor: 'test', description: 'fake' },
        });
      });
    }
    if (m.type === 'setRing' && this.kind === 'render') {
      queueMicrotask(() => this.emit({ v: PROTOCOL_VERSION, type: 'firstFrame' }));
    }
  }

  terminate(): void {}
}

const SHARED_BUNDLE_FLAGS = [
  explorerAvatarsFlag,
  sharedDirectoryFlag,
  sharedEditsFlag,
  sharedWorldSyncFlag,
  sharedWorldsFlag,
] as const;

let sk: Skeleton | undefined;
const origUrl = `${location.pathname}${location.search}${location.hash}`;
const origFetch = globalThis.fetch;

afterEach(async () => {
  if (sk) {
    await (sk.stopAsync ? sk.stopAsync() : Promise.resolve(sk.stop()));
    sk = undefined;
  }
  await new Promise((r) => setTimeout(r, 30));
  globalThis.fetch = origFetch;
  history.replaceState(null, '', origUrl);
  document.body.replaceChildren();
  for (const el of document.querySelectorAll(
    'style[data-aw-shared-edits-style], style[data-aw-shared-edits-stub-style], #aw-shared-directory-styles, #aw-report-style',
  )) {
    el.remove();
  }
  vi.restoreAllMocks();
});

async function bootSharedRoute(pathname: string, search = '') {
  history.replaceState(null, '', `${pathname}${search}`);
  const fetchedUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    fetchedUrls.push(url);
    return new Response(
      JSON.stringify({ ok: true, worlds: [], ops: [], edits: [], stones: [], events: [] }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }) as typeof fetch;

  const canvas = document.createElement('canvas');
  const message = document.createElement('div');
  document.body.append(canvas, message);

  let renderWorker: FakeWorker | undefined;
  const workers: WorkerFactory = (kind) => {
    const w = new FakeWorker(kind);
    if (kind === 'render' && !renderWorker) renderWorker = w;
    return w as unknown as Worker;
  };

  const skeleton = startSkeleton(
    {
      canvas,
      message,
      location: { pathname, search, hash: '' },
      history: { replaceState: () => {}, state: null },
      workers,
      hasWebGPU: true,
      workerFlags: [],
      dev: false,
      telemetry: false,
      reload: null,
      genWorkers: 1,
    },
    SHARED_BUNDLE_FLAGS,
  );
  sk = skeleton;
  await expect(skeleton.app.started).resolves.toBe(true);
  await expect(skeleton.applied).resolves.toBe(true);
  return { skeleton, fetchedUrls, renderWorker };
}

describe('shared-worlds umbrella flag (browser, #5907)', () => {
  it('mounts shared HUD pills and wires explorer-avatars on /w/<ring> with zero ?flags=', async () => {
    const { skeleton, fetchedUrls, renderWorker } = await bootSharedRoute('/w/amber-hollow', '');

    expect(skeleton.app.flags).toContain('shared-world-sync');
    expect(skeleton.app.flags).toContain('shared-edits');
    expect(skeleton.app.flags).toContain('explorer-avatars');
    expect(skeleton.app.flags).toContain('shared-directory');

    const initMsg = renderWorker?.messages.find((m) => (m as { type?: string }).type === 'init') as
      | { flags?: readonly string[] }
      | undefined;
    expect(initMsg?.flags).toContain('explorer-avatars');
    expect(
      renderWorker?.messages.some(
        (m) => (m as { __arcwardExplorerAvatarsPort?: boolean }).__arcwardExplorerAvatarsPort,
      ),
    ).toBe(true);

    await vi.waitFor(
      () => {
        expect(document.querySelector('[data-panel="shared-edits"] .aw-se-pill')).not.toBeNull();
        expect(
          document.querySelector('[data-panel="shared-directory"] .aw-sd-pill'),
        ).not.toBeNull();
        expect(document.querySelector('.aw-report-trigger')).not.toBeNull();
      },
      { interval: 15, timeout: 10_000 },
    );

    // shared-directory must remain quiet on boot until opened.
    expect(fetchedUrls.some((u) => u.includes('/_/w/directory'))).toBe(false);
  });

  it('keeps /r/<ring> completely silent with zero /_/w/ requests and zero shared HUD pills', async () => {
    const { skeleton, fetchedUrls, renderWorker } = await bootSharedRoute('/r/amber-hollow', '');

    expect(skeleton.app.flags).not.toContain('shared-world-sync');
    expect(skeleton.app.flags).not.toContain('shared-edits');
    expect(skeleton.app.flags).not.toContain('explorer-avatars');
    expect(skeleton.app.flags).not.toContain('shared-directory');
    expect(
      renderWorker?.messages.some(
        (m) => (m as { __arcwardExplorerAvatarsPort?: boolean }).__arcwardExplorerAvatarsPort,
      ),
    ).toBe(false);

    await new Promise((r) => setTimeout(r, 120));
    expect(fetchedUrls.filter((u) => u.includes('/_/w/'))).toEqual([]);
    expect(document.querySelector('[data-panel="shared-edits"]')).toBeNull();
    expect(document.querySelector('[data-panel="shared-directory"]')).toBeNull();
    expect(document.querySelector('.aw-report-trigger')).toBeNull();
  });

  it('disables all four shared features on /w/<ring>?flags=no-shared-worlds', async () => {
    const { skeleton, fetchedUrls, renderWorker } = await bootSharedRoute(
      '/w/amber-hollow',
      '?flags=no-shared-worlds',
    );

    expect(skeleton.app.flags).not.toContain('shared-world-sync');
    expect(skeleton.app.flags).not.toContain('shared-edits');
    expect(skeleton.app.flags).not.toContain('explorer-avatars');
    expect(skeleton.app.flags).not.toContain('shared-directory');
    expect(
      renderWorker?.messages.some(
        (m) => (m as { __arcwardExplorerAvatarsPort?: boolean }).__arcwardExplorerAvatarsPort,
      ),
    ).toBe(false);

    await new Promise((r) => setTimeout(r, 120));
    expect(fetchedUrls.filter((u) => u.includes('/_/w/'))).toEqual([]);
    expect(document.querySelector('[data-panel="shared-edits"]')).toBeNull();
    expect(document.querySelector('[data-panel="shared-directory"]')).toBeNull();
    expect(document.querySelector('.aw-report-trigger')).toBeNull();
  });
});
