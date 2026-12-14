import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../discover.ts';
import { PRESERVED_REFERENCE_VIEWS } from './manifest.ts';
import { resolveGalleryEntryFacts, verifyGalleryEntryFacts } from './resolve.ts';
import {
  GALLERY_COVERAGE_AXES,
  GALLERY_MAX_DISTINCT_WORLDS,
  GALLERY_MIN_DISTINCT_WORLDS,
  type GalleryCoverageAxis,
  type GalleryCoverageRow,
  type GalleryEntry,
  type GalleryManifestValidation,
  type GallerySubset,
  type PreservedReferenceView,
} from './types.ts';

/** Computes the `#5994` contrast coverage table across all 9 required visual axes. */
export function buildCoverageMatrix(entries: readonly GalleryEntry[]): GalleryCoverageRow[] {
  const byAxis = new Map<GalleryCoverageAxis, { worlds: Set<string>; ids: Set<string> }>();
  for (const axis of GALLERY_COVERAGE_AXES) {
    byAxis.set(axis, { worlds: new Set<string>(), ids: new Set<string>() });
  }
  for (const entry of entries) {
    for (const axis of entry.coverage) {
      const bucket = byAxis.get(axis);
      if (!bucket) continue;
      bucket.worlds.add(entry.worldGroupId);
      bucket.ids.add(entry.id);
    }
  }
  return GALLERY_COVERAGE_AXES.map((axis) => {
    const bucket = byAxis.get(axis) ?? { worlds: new Set<string>(), ids: new Set<string>() };
    const worldIds = [...bucket.worlds];
    const entryIds = [...bucket.ids];
    return {
      axis,
      worldIds,
      entryIds,
      covered: worldIds.length > 0,
    };
  });
}

/** Formats the coverage table in Markdown so missing contrast areas stand out immediately. */
export function formatCoverageTableMarkdown(coverage: readonly GalleryCoverageRow[]): string {
  const lines = [
    '| Coverage axis | Distinct worlds | Entry IDs | Status |',
    '| --- | ---: | --- | --- |',
  ];
  for (const row of coverage) {
    lines.push(
      `| \`${row.axis}\` | ${row.worldIds.length} | ${row.entryIds.length > 0 ? row.entryIds.join(', ') : '_(missing)_'} | ${row.covered ? 'PASS' : 'HOLE'} |`,
    );
  }
  return lines.join('\n');
}

export interface ValidateManifestOptions {
  readonly repoRoot?: string;
  readonly checkPreservedFiles?: boolean;
  readonly resolveWorldFacts?: boolean;
  readonly preservedRefs?: readonly PreservedReferenceView[];
}

/**
 * Validates gallery manifest uniqueness, required fields, world count bounds (`20–30`),
 * coverage matrix completeness, ordinary/difficult tag coverage, preserved `ref-*` entries,
 * and deterministic world + camera resolution.
 */
export function validateGalleryManifest(
  entries: readonly GalleryEntry[],
  options: ValidateManifestOptions = {},
): GalleryManifestValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const checkFiles = options.checkPreservedFiles ?? true;
  const resolveFacts = options.resolveWorldFacts ?? true;
  const preservedRefs = options.preservedRefs ?? PRESERVED_REFERENCE_VIEWS;

  const seenIds = new Set<string>();
  const seenAddresses = new Set<string>();
  const distinctWorldGroups = new Set<string>();
  const distinctRingKeys = new Set<string>();
  const preservedSet = new Set<string>(preservedRefs.map((r) => r.id));

  for (const entry of entries) {
    if (!entry.id || !/^[a-z0-9][a-z0-9-]*$/.test(entry.id)) {
      errors.push(`Invalid gallery entry id "${entry.id}"`);
    }
    if (seenIds.has(entry.id)) {
      errors.push(`Duplicate gallery entry id "${entry.id}"`);
    }
    seenIds.add(entry.id);

    if (preservedSet.has(entry.id)) {
      errors.push(`Gallery entry "${entry.id}" collides with preserved reference view ID`);
    }

    if (seenAddresses.has(entry.canonicalAddress)) {
      errors.push(`Duplicate canonicalAddress "${entry.canonicalAddress}" on "${entry.id}"`);
    }
    seenAddresses.add(entry.canonicalAddress);

    if (!entry.reasonForInclusion.trim()) {
      errors.push(`Entry "${entry.id}" is missing reasonForInclusion`);
    }
    if (entry.tags.length === 0) {
      errors.push(`Entry "${entry.id}" must specify at least one tag`);
    }
    if (entry.coverage.length === 0) {
      errors.push(`Entry "${entry.id}" must cover at least one contrast axis`);
    }
    if (entry.clock.t < 0 || entry.clock.t >= 1 || !Number.isFinite(entry.clock.t)) {
      errors.push(`Entry "${entry.id}" clock.t must be in [0, 1); got ${entry.clock.t}`);
    }
    if (
      entry.camera.fovDeg < 30 ||
      entry.camera.fovDeg > 120 ||
      !Number.isFinite(entry.camera.fovDeg)
    ) {
      errors.push(`Entry "${entry.id}" fovDeg must be in [30, 120]; got ${entry.camera.fovDeg}`);
    }
    if (entry.viewport.width <= 0 || entry.viewport.height <= 0) {
      errors.push(
        `Entry "${entry.id}" has invalid viewport ${entry.viewport.width}x${entry.viewport.height}`,
      );
    }

    distinctWorldGroups.add(entry.worldGroupId);
    distinctRingKeys.add(entry.expectations.ringKey);

    if (resolveFacts) {
      try {
        const facts = resolveGalleryEntryFacts(entry);
        const mismatches = verifyGalleryEntryFacts(entry, facts);
        for (const m of mismatches) {
          errors.push(
            `Entry "${entry.id}" world-drift on ${m.field}: expected ${m.expected}, observed ${m.observed}`,
          );
        }
      } catch (err) {
        errors.push(
          `Entry "${entry.id}" failed deterministic world resolution: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  const distinctWorldCount = Math.min(distinctWorldGroups.size, distinctRingKeys.size);
  if (
    distinctWorldCount < GALLERY_MIN_DISTINCT_WORLDS ||
    distinctWorldCount > GALLERY_MAX_DISTINCT_WORLDS
  ) {
    errors.push(
      `Distinct world count must be ${GALLERY_MIN_DISTINCT_WORLDS}–${GALLERY_MAX_DISTINCT_WORLDS}; got ${distinctWorldCount} (groups=${distinctWorldGroups.size}, ringKeys=${distinctRingKeys.size})`,
    );
  }
  if (distinctRingKeys.size !== distinctWorldGroups.size) {
    warnings.push(
      `Multiple shots share a world identity: ${entries.length} entries across ${distinctRingKeys.size} distinct ringKeys`,
    );
  }

  const coverage = buildCoverageMatrix(entries);
  for (const row of coverage) {
    if (!row.covered) {
      errors.push(`Coverage hole: axis "${row.axis}" has zero curated worlds`);
    }
  }

  if (!entries.some((e) => e.tags.includes('ordinary-arrival'))) {
    errors.push('Gallery must include at least one "ordinary-arrival" entry');
  }
  if (!entries.some((e) => e.tags.includes('difficult-regression'))) {
    errors.push('Gallery must include at least one "difficult-regression" entry');
  }

  if (preservedRefs.length < 7) {
    errors.push(`Expected 7 preserved legacy ref-* views; got ${preservedRefs.length}`);
  }
  if (checkFiles) {
    for (const ref of preservedRefs) {
      const sceneAbs = join(repoRoot, ref.scenePath);
      if (!existsSync(sceneAbs)) {
        errors.push(`Preserved reference scene missing: ${ref.scenePath}`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    entryCount: entries.length,
    distinctWorldCount,
    preservedRefCount: preservedRefs.length,
    coverage,
    errors,
    warnings,
  };
}

export interface GallerySelectionFilter {
  readonly subset?: GallerySubset | 'custom';
  readonly ids?: readonly string[];
  readonly tags?: readonly string[];
}

/**
 * Selects gallery entries by explicit IDs, subset (`pilot` | `quick` | `full`), or tag filter,
 * throwing a descriptive error if any explicit ID or tag matches nothing.
 */
export function selectGalleryEntries(
  entries: readonly GalleryEntry[],
  filter: GallerySelectionFilter = {},
): readonly GalleryEntry[] {
  const byId = new Map(entries.map((e) => [e.id, e]));

  if (filter.ids && filter.ids.length > 0) {
    const selected: GalleryEntry[] = [];
    const seen = new Set<string>();
    const unknown: string[] = [];
    for (const rawId of filter.ids) {
      const id = rawId.trim();
      if (!id) continue;
      const entry = byId.get(id);
      if (!entry) {
        unknown.push(id);
        continue;
      }
      if (!seen.has(id)) {
        seen.add(id);
        selected.push(entry);
      }
    }
    if (unknown.length > 0) {
      throw new Error(
        `Unknown gallery entry id(s): ${unknown.join(', ')}. Available: ${entries.map((e) => e.id).join(', ')}`,
      );
    }
    return selected;
  }

  const subset = filter.subset && filter.subset !== 'custom' ? filter.subset : 'pilot';
  let result = entries.filter((e) => e.subsets.includes(subset));

  if (filter.tags && filter.tags.length > 0) {
    const wanted = new Set(filter.tags.map((t) => t.trim().toLowerCase()).filter(Boolean));
    result = entries.filter((e) => e.tags.some((tag) => wanted.has(tag.toLowerCase())));
    if (result.length === 0) {
      throw new Error(`No gallery entries match tags: ${[...wanted].join(', ')}`);
    }
  }

  return result;
}
