// @arcward/input: Main-thread input capture into the shared input snapshot.
// Public entry point. Other packages may import only from here.
export {
  ACTIONS,
  type Action,
  type Bindings,
  compileBindings,
  defaultBindings,
  mouseCode,
} from './bindings.ts';
export { type InputHandle, type InputOptions, startInput } from './capture.ts';
