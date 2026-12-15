// Lazy-loaded `@arcward/input` bridge (`#5374`): keeps `startInput`, `capture.ts`, and `wheel.ts`
// out of the synchronous bare `/` `boot-shell` preload while letting Rolldown tree-shake unused
// MIDI / flight-stick / orientation / rebind exports from `@arcward/input`.
export { defaultBindings, startInput } from '@arcward/input';
