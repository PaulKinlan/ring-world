// Pure ring-class and star-class data module with zero schema or sibling-domain dependencies (#6295).
import type { RingClass, StarClass } from '@arcward/core';
import { folderData, loadFolder, safeKeyText } from './folder.ts';
import type { RingClassData, StarClassData } from './types.ts';

export const ringClassFiles = /* @__PURE__ */ loadFolder<RingClassData>(
  import.meta.glob('./ring-classes/*.json', { eager: true, import: 'default' }),
);
export const starClassFiles = /* @__PURE__ */ loadFolder<StarClassData>(
  import.meta.glob('./star-classes/*.json', { eager: true, import: 'default' }),
);

/** All ring classes, sorted by id. */
export const ringClasses: readonly RingClassData[] = /* @__PURE__ */ folderData(ringClassFiles);
/** All star classes, sorted by id. */
export const starClasses: readonly StarClassData[] = /* @__PURE__ */ folderData(starClassFiles);

/** The ring class with this id. Throws if there is no file for it. */
export function ringClass(id: RingClass): RingClassData {
  const rc = typeof id === 'string' ? ringClasses.find((r) => r.id === id) : undefined;
  if (!rc) throw new Error(`no ring class "${safeKeyText(id)}"`);
  return rc;
}

/** The star class with this id. Throws if there is no file for it. */
export function starClass(id: StarClass): StarClassData {
  const sc = typeof id === 'string' ? starClasses.find((s) => s.id === id) : undefined;
  if (!sc) throw new Error(`no star class "${safeKeyText(id)}"`);
  return sc;
}
