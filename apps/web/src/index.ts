// @arcward/web: The game page: boot sequence, worker wiring, URL sync, Vite dev server.
// Public entry point. Other packages may import only from here.
export {
  type App,
  type AppOptions,
  defaultWorkers,
  genWorkerCount,
  NO_WEBGPU_MESSAGE,
  readAddress,
  startApp,
  type WorkerFactory,
  type WorkerKind,
} from './app.ts';
export { type Clock, type Throttle, throttle } from './url-sync.ts';
export { addressFromView, type Place, placeFromAddress, sectorOf } from './world.ts';
