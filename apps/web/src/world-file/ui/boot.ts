// Puts "Your world" into the Options panel once that panel exists (`?flags=world-file`).
import { resolveWebBuildInfo } from '../../build-info.ts';
import { mountWorldFilePanel, type WorldFilePanel, type WorldFilePanelOptions } from './panel.ts';

/** The grid of sections inside the Options dialog (`@arcward/ui` options panel). */
export const OPTIONS_GRID_SELECTOR = 'dialog.aw-opt-dialog .aw-opt-grid';

export interface WorldFileBootOptions extends Omit<WorldFilePanelOptions, 'host'> {
  readonly doc?: Document;
}

/**
 * Mounts the section now if Options is on the page, or as soon as it appears. Returns a
 * function that removes it again.
 */
export function attachWorldFile(options: WorldFileBootOptions = {}): () => void {
  const doc = options.doc ?? document;
  let panel: WorldFilePanel | undefined;
  let observer: MutationObserver | undefined;
  let build = options.build;
  if (build === undefined) {
    try {
      const info = resolveWebBuildInfo();
      build = info.shortCommit || info.buildId || undefined;
    } catch {
      build = undefined;
    }
  }

  const tryMount = (): boolean => {
    const host = doc.querySelector<HTMLElement>(OPTIONS_GRID_SELECTOR);
    if (!host) return false;
    panel = mountWorldFilePanel({ ...options, doc, host, build });
    return true;
  };

  if (!tryMount() && typeof MutationObserver === 'function' && doc.body) {
    observer = new MutationObserver(() => {
      if (tryMount()) {
        observer?.disconnect();
        observer = undefined;
      }
    });
    observer.observe(doc.body, { childList: true, subtree: true });
  }

  return () => {
    observer?.disconnect();
    observer = undefined;
    panel?.stop();
    panel = undefined;
  };
}
