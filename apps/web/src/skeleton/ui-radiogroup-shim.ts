// Narrow re-export shim so `bare-launchers.ts` lazy-loads ONLY `wireRadioGroup` without
// retaining `@arcward/ui`'s full barrel namespace chunk on bare `/` (#4765).
export { wireRadioGroup } from '@arcward/ui';
