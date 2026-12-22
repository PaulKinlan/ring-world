// Attaches the day thread once the ring is ready, and answers a request to open the fires or seeds panel that came before it was.
import type { App } from '../app.ts';
import { attachDayThread, type DayThreadController } from './boot.ts';

const PANELS = [
  ['arcward:open-signal-fires', '.aw-signal-fires', 'openFires'],
  ['arcward:open-seed-carrying', '.aw-seed-carrying', 'openSeeds'],
] as const;

export function mountDayThread(app: App): () => void {
  /** Hands the render worker its fires port the first time there is a fire to draw. */
  const openFiresPort = (): MessagePort | null => {
    if (!app.render) return null;
    const { port1, port2 } = new MessageChannel();
    // A private handoff to the worker's lazy bridge, outside the typed page messages.
    app.render.send({ __arcwardSignalFiresPort: true, port: port2 } as never, [port2]);
    return port1;
  };
  let stopped = false;
  let controller: DayThreadController | undefined;
  let early: 'openFires' | 'openSeeds' | undefined;
  const offs = PANELS.map(([event, panel, open]) => {
    const onOpen = (ev: Event): void => {
      if (ev.defaultPrevented || document.querySelector(panel)) return;
      ev.preventDefault();
      if (controller) void controller[open]();
      else early = open;
    };
    document.addEventListener(event, onOpen);
    return () => document.removeEventListener(event, onOpen);
  });
  void Promise.resolve(app.ringReady).then(() => {
    if (stopped) return;
    controller = attachDayThread(app, { openFiresPort });
    if (early) void controller[early]();
  });
  return () => {
    stopped = true;
    for (const off of offs) off();
    controller?.stop();
  };
}
