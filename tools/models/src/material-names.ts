// A model names its own materials: `materials[i]` is the name of material id `i` in that model
// (decision 2026-12-09-per-model-material-names). Ids have no meaning across models.
import { isModelMaterialName } from '@arcward/core';

/** Problems with a model's `materials` list, given the highest material id its vertices use. */
export function materialNameErrors(
  label: string,
  materials: readonly string[],
  maxMaterialId: number,
): string[] {
  const errors: string[] = [];
  if (maxMaterialId >= materials.length) {
    errors.push(
      `${label}: material id ${maxMaterialId} is used but 'materials' names only ${materials.length} (ids 0..${materials.length - 1})`,
    );
  }
  const firstId = new Map<string, number>();
  materials.forEach((name, id) => {
    if (!isModelMaterialName(name)) {
      errors.push(
        `${label}: material name '${name}' (id ${id}) is not valid: use lower-case letters, digits and inner hyphens`,
      );
      return;
    }
    const seen = firstId.get(name);
    if (seen !== undefined) {
      errors.push(`${label}: material name '${name}' is listed for ids ${seen} and ${id}`);
    } else {
      firstId.set(name, id);
    }
  });
  return errors;
}
