// Top-level shipped content validation entry points, kept separate from runtime ring/star lookups (#6295).
import { type ContentIssue, formatIssues, validateContent } from './load.ts';
import { ringClasses, ringClassFiles, starClasses, starClassFiles } from './rings.ts';
import { validateSurvivalItems } from './survival-items/index.ts';
import { materialFiles, materials, provinceStyleFiles, provinceStyles } from './terrain.ts';
import { validateWater } from './water/index.ts';

/** Checks this package's own data. Returns an empty list when valid. */
export function validate(): ContentIssue[] {
  return [
    ...validateContent({
      ringClasses,
      starClasses,
      materials,
      provinceStyles,
      files: {
        ringClasses: ringClassFiles,
        starClasses: starClassFiles,
        materials: materialFiles,
        provinceStyles: provinceStyleFiles,
      },
    }),
    ...validateWater(),
    ...validateSurvivalItems(),
  ];
}

/** Like validate(), but throws one error listing every problem. */
export function assertValid(): void {
  const issues = validate();
  if (issues.length > 0) throw new Error(`invalid content:\n${formatIssues(issues)}`);
}
