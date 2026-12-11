// Vista hunts (idea G7, design 57, task `worldgen-vista-hunt`): the day's photograph to find.
export { type VistaHuntOptions, vistaDayIndex, vistaHunt } from './hunt.ts';
export { ARCH_ELEVATION_RAD, vistaFacts, vistaHolds, vistaSubjectDirs } from './predicate.ts';
export {
  VISTA_SIGHT_RANGE_M,
  type VistaGround,
  vistaOffsetPos,
  vistaSightBlocked,
} from './sight.ts';
export { VISTA_TEMPLATES, vistaTemplate } from './templates.ts';
export {
  VISTA_HUNTS_FLAG,
  type VistaFacts,
  type VistaHunt,
  type VistaLight,
  type VistaPhase,
  type VistaPlace,
  type VistaPlaceKind,
  type VistaPose,
  type VistaSubject,
  type VistaTemplate,
  type VistaTemplateId,
  type VistaTolerance,
  type VistaWindow,
} from './types.ts';
export { fractionInWindow, vistaWindow } from './window.ts';
