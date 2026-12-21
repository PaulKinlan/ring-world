// Ephemeral Web Worker entrypoint for sidekick layout scripts (Design 77 §6, Issue #7196).
// One worker is spawned per script and terminated immediately after returning one result.
// The QuickJS engine is imported statically here, so it loads only inside this worker.
import { createLayoutWorkerHost } from './host.ts';
import { quickJsRuntimeLoader } from './quickjs-engine.ts';

interface DedicatedWorkerScopeLike {
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  postMessage(msg: unknown): void;
}

function isDedicatedWorkerContext(): boolean {
  return (
    typeof self !== 'undefined' &&
    typeof (self as { postMessage?: unknown }).postMessage === 'function' &&
    typeof window === 'undefined'
  );
}

if (isDedicatedWorkerContext()) {
  const host = createLayoutWorkerHost(quickJsRuntimeLoader);
  const scope = self as unknown as DedicatedWorkerScopeLike;
  let handled = false;
  scope.addEventListener('message', (ev: MessageEvent) => {
    if (handled) return;
    handled = true;
    void host.handleRequest(ev?.data).then((response) => {
      try {
        scope.postMessage(response);
      } catch {
        // Ignore postMessage errors if host already terminated this ephemeral worker.
      }
    });
  });
}
