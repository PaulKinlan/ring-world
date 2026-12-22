import {
  type MainToRender,
  PROTOCOL_VERSION,
  type Quality,
  type QualityPreset,
  type RenderToMain,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { Renderer, SnapshotSource } from './frame/renderer.ts';

type BuildCaptureMod = typeof import('./sidekick-capture-build/index.ts');
let buildCaptureMod: Promise<BuildCaptureMod> | undefined;

/**
 * Loads `sidekick-capture-build/` (and through it `sidekick-capture/`) on the first accepted
 * capture request, so the render worker starts without either module (design 39 §8).
 */
function loadBuildCapture(): Promise<BuildCaptureMod> {
  buildCaptureMod ??= import('./sidekick-capture-build/index.ts');
  return buildCaptureMod;
}

type Setup = Extract<MainToRender, { type: 'setRing' }>;
type Request = Extract<MainToRender, { type: 'captureSidekickBuild' }>;
type Reply = Extract<RenderToMain, { type: 'sidekickBuildCapture' }>;

interface Host {
  renderer: Renderer;
  view: SnapshotSource;
  input: SnapshotSource;
  canvas: OffscreenCanvas;
  flags: ReadonlySet<string>;
  quality(): Quality;
  preset(): QualityPreset | undefined;
  post(message: Reply, transfer?: ArrayBuffer[]): void;
}

export function createWorkerBuildCapture(host: Host) {
  let current: Pick<Setup, 'spec' | 'buildCaptureContext'> | undefined;
  let busy = false;
  const { renderer, view, input, canvas, flags } = host;

  async function handle({ id, ringKey: key, job, parts }: Request) {
    const deny = () =>
      host.post({ type: 'sidekickBuildCapture', v: PROTOCOL_VERSION, id, webps: null });
    const setup = current;
    const context = setup?.buildCaptureContext;
    if (busy || !setup || !context || !Number.isSafeInteger(id) || id < 0) return deny();

    // The snapshot readers survive ring changes. Pin this request to one setRing
    // instead, including when a shared world uses exactly the same ring spec.
    const scene = () => {
      if (
        current !== setup ||
        renderer.ring !== setup.spec ||
        !flags.has('sidekick') ||
        !flags.has('sidekick-build')
      )
        throw new Error('Build capture context expired');
      return {
        solo: context.solo,
        pathname: context.pathname,
        buildEnabled: true,
        aspect: canvas.width / canvas.height,
        circumferenceM: setup.spec.circumferenceM,
        view,
        input,
      };
    };
    busy = true;
    try {
      if (key !== ringKey(setup.spec)) return deny();
      const { createBuildCapture } = await loadBuildCapture();
      // The ring or flags may have changed while the module loaded.
      scene();
      const preset = host.preset();
      const capture = createBuildCapture({
        renderer,
        flags,
        scene,
        quality: host.quality(),
        ...(preset ? { preset } : {}),
      });
      const [first, second] = await capture(job, parts);
      scene();
      const webps = [first.reply.webp, second.reply.webp] as const;
      host.post({ type: 'sidekickBuildCapture', v: PROTOCOL_VERSION, id, webps }, [...webps]);
    } catch {
      deny();
    } finally {
      busy = false;
    }
  }

  return {
    setRing(setup?: Setup) {
      current = setup?.buildCaptureContext
        ? { spec: setup.spec, buildCaptureContext: { ...setup.buildCaptureContext } }
        : undefined;
    },
    handle,
  };
}
