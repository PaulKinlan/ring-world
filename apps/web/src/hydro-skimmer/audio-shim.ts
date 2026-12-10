// Narrow static re-export shim so `hydro-skimmer/boot.ts` does not defeat `@arcward/audio`
// tree-shaking via dynamic namespace `import('@arcward/audio')` (#4765).
export { HydroSkimmerSynth } from '@arcward/audio';
