// Terrain material and province-style data module isolated from cold-boot ring/star lookups (#6295).
import { folderData, loadFolder, safeKeyText } from './folder.ts';
import type { MaterialData, ProvinceStyleData } from './types.ts';

export const materialFiles = /* @__PURE__ */ loadFolder<MaterialData>(
  import.meta.glob('./materials/*.json', { eager: true, import: 'default' }),
);
export const provinceStyleFiles = /* @__PURE__ */ loadFolder<ProvinceStyleData>(
  import.meta.glob('./province-styles/*.json', { eager: true, import: 'default' }),
);

/** All terrain materials, sorted by numeric id. */
export const materials: readonly MaterialData[] = /* @__PURE__ */ folderData(materialFiles);
/** All province styles, sorted by id. */
export const provinceStyles: readonly ProvinceStyleData[] =
  /* @__PURE__ */ folderData(provinceStyleFiles);

/** The material with this key, e.g. 'rock'. Throws if there is none. */
export function material(key: string): MaterialData {
  const m = typeof key === 'string' ? materials.find((x) => x.key === key) : undefined;
  if (!m) throw new Error(`no material "${safeKeyText(key)}"`);
  return m;
}
