// Tiny zero-dependency link between the cylinder controller and the ring picker's Habitat row,
// so the picker can read and drive the controller without importing `@arcward/render` into the
// cold-boot chunk (see `flags/oneill-cylinder.ts`). One controller per app: the
// `?flags=oneill-cylinder` pill and the picker share it and stay in step.
import type { App } from '../app.ts';
import type { OneillCylinderController } from './boot.ts';

const controllers = new WeakMap<App, OneillCylinderController>();

/** Records `controller` as the cylinder controller of `app`; returns a disposer. */
export function registerCylinderController(
  app: App,
  controller: OneillCylinderController,
): () => void {
  controllers.set(app, controller);
  return () => {
    if (controllers.get(app) === controller) controllers.delete(app);
  };
}

/** The live cylinder controller of `app`, when one is attached. */
export function cylinderControllerOf(app: App): OneillCylinderController | undefined {
  return controllers.get(app);
}
