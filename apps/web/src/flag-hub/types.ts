// Public DOM event and payload contracts for `?flags=flag-hub` (docs/tasks/web-flag-hub-flag.md, #1413).
// Paired with `@ui-craft` `ui-flag-hub` (`packages/ui/src/panels/flag-hub`).

export const FLAG_HUB_FLAG = 'flag-hub';

export const FLAG_HUB_EVENT = 'arcward:flag-hub';
export const FLAG_HUB_READY_EVENT = 'arcward:flag-hub-ready';
export const FLAG_HUB_APPLY_EVENT = 'arcward:flag-hub-apply';

export interface FlagHubItem {
  readonly name: string;
  readonly task: string;
  readonly turnsOn: string;
  readonly active: boolean;
}

export interface FlagHubDetail {
  readonly active: boolean;
  readonly visible?: boolean;
  readonly activeFlags: readonly string[];
  readonly availableFlags: readonly FlagHubItem[];
  readonly urlPreview: string;
}

export interface FlagHubApplyDetail {
  readonly flags: readonly string[];
  readonly keepHub?: boolean;
}
