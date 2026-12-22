import type { App, AppOptions } from '../app.ts';

export interface BootHostMeta {
  readonly canvas?: HTMLElement;
  readonly hasWebGPU?: boolean;
  /** The sim worker may be created after startApp returns. */
  readonly getSimWorker?: () => Worker | null;
}

const hostMetaByApp = new WeakMap<App, BootHostMeta>();

export function linkBootHost(
  { canvas, hasWebGPU }: AppOptions,
  app: App,
  getSimWorker?: () => Worker | null,
): void {
  if (typeof app !== 'object' || app === null) return;
  hostMetaByApp.set(app, {
    ...(getSimWorker ? { getSimWorker } : {}),
    ...(canvas ? { canvas } : {}),
    ...(hasWebGPU !== undefined ? { hasWebGPU } : {}),
  });
}

/** Returns host metadata captured by the skeleton that started `app`. */
export function getBootHostMeta(app: App | null | undefined): BootHostMeta | undefined {
  return app ? hostMetaByApp.get(app) : undefined;
}
