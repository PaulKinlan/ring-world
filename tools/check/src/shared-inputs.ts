// Keep package selection and browser planning aligned with the scoped workspace task inputs.
const ASSET_PREFIXES = ['assets/models/', 'assets/surfaces/', 'assets/flora/fronds/'] as const;
export const ROOT_INPUT_PREFIXES = [...ASSET_PREFIXES, '.githooks/'] as const;

export function isSharedAsset(path: string): boolean {
  return ASSET_PREFIXES.some((prefix) => path.startsWith(prefix));
}
