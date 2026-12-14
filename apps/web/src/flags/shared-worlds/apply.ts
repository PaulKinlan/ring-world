// Lazy runtime activator for `/w/<ring>` shared-worlds umbrella flag (#5907).
// Loaded via dynamic `import()` only when `/w/` opens (never on bare `/` or `/r/`).
import { parseFlags } from '@arcward/core';
import type { App } from '../../app.ts';

function resolveWindowSearch(): string {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
      return window.location.search;
    }
    if (typeof globalThis.location?.search === 'string') {
      return globalThis.location.search;
    }
  } catch {
    // Ignore cross-origin or synthetic location errors.
  }
  return '';
}

function isFlagOptedOut(requested: ReadonlySet<string>, name: string): boolean {
  return requested.has(`no-${name}`) || requested.has(`-${name}`);
}

function collectRequestedFlags(app: Pick<App, 'address'> | null | undefined): Set<string> {
  const combined = new Set(parseFlags(resolveWindowSearch()));
  if (Array.isArray(app?.address?.flags)) {
    for (const token of app.address.flags) {
      if (typeof token === 'string' && token.length > 0) combined.add(token);
    }
  }
  return combined;
}

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

function runChildLoader(
  load: () => Promise<(() => void) | undefined>,
  isStopped: () => boolean,
  childStops: Array<() => void>,
): void {
  void load().then(
    (off) => {
      if (typeof off !== 'function') return;
      if (isStopped()) {
        try {
          off();
        } catch {
          // Ignore teardown errors during cancelled boot.
        }
        return;
      }
      childStops.push(off);
    },
    () => {
      // Optional feature flag: dynamic load failure never blocks the game.
    },
  );
}

/** Activates all non-disabled `/w/` shared-world child flags and returns a combined teardown. */
export function activateSharedWorldsChildren(
  app: App,
  initialRenderPort: MessagePort | null,
): () => void {
  let stopped = false;
  let renderPort = initialRenderPort;
  const childStops: Array<() => void> = [];

  const requested = collectRequestedFlags(app);
  if (isFlagOptedOut(requested, 'shared-worlds')) {
    closePortQuietly(renderPort);
    renderPort = null;
    return () => {
      stopped = true;
    };
  }

  const explicit = new Set(Array.isArray(app.address?.flags) ? app.address.flags : []);
  const shouldEnable = (name: string) => !isFlagOptedOut(requested, name) && !explicit.has(name);

  if (shouldEnable('shared-world-sync')) {
    runChildLoader(
      () => import('../shared-world-sync.ts').then((m) => m.default.apply?.(app)),
      () => stopped,
      childStops,
    );
  }
  if (shouldEnable('shared-edits')) {
    runChildLoader(
      () => import('../shared-edits.ts').then((m) => m.default.apply?.(app)),
      () => stopped,
      childStops,
    );
  }
  if (shouldEnable('explorer-avatars')) {
    const portToClaim = renderPort;
    renderPort = null;
    runChildLoader(
      () =>
        import('../explorer-avatars.ts').then((m) => m.applyExplorerAvatarsFlag(app, portToClaim)),
      () => stopped,
      childStops,
    );
  } else {
    closePortQuietly(renderPort);
    renderPort = null;
  }
  if (shouldEnable('shared-directory')) {
    runChildLoader(
      () => import('../shared-directory.ts').then((m) => m.default.apply?.(app)),
      () => stopped,
      childStops,
    );
  }

  return () => {
    if (stopped) return;
    stopped = true;
    closePortQuietly(renderPort);
    renderPort = null;
    for (const stopChild of childStops.splice(0).reverse()) {
      try {
        stopChild();
      } catch {
        // Ignore child teardown throws.
      }
    }
  };
}
