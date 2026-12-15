declare module 'virtual:arcward-flag-manifest' {
  export interface BootFlagDescriptor {
    readonly name: string;
    readonly defaultEnabled?: boolean;
    readonly isDefault?: boolean;
    readonly replacesSkeletonHud?: boolean;
    readonly configure?: boolean;
    readonly apply?: boolean;
    readonly bootPorts?: readonly import('./flag-helpers.ts').BootWorkerPortSpec[];
    readonly bootWorkerFlags?: readonly string[];
    readonly bootStripWorkerFlags?: readonly string[];
    readonly bootEnableSmartQualityDefault?: boolean;
    readonly sharedRouteOnly?: boolean;
    readonly coarsePointerOnly?: boolean;
  }

  export interface DefaultFlagManifestEntry {
    readonly name: string;
    readonly defaults: {
      readonly group: import('./flag-helpers.ts').DefaultGroup;
      readonly order: number;
    };
  }

  export const EAGER_DEFAULT_CONFIGURE_FLAGS: readonly import('./flag-helpers.ts').FeatureFlag[];
  export const DEFAULT_FLAG_ENTRIES: readonly DefaultFlagManifestEntry[];
  export const BOOT_FLAG_DESCRIPTORS: readonly BootFlagDescriptor[];
}

declare module 'virtual:arcward-default-flags-lazy' {
  export const DEFAULT_APPLY_FLAGS: readonly import('./flag-helpers.ts').FeatureFlag[];
}

declare module 'virtual:arcward-optin-flags-lazy' {
  export const OPTIN_LAZY_FLAGS: readonly import('./flag-helpers.ts').FeatureFlag[];
}

declare module 'virtual:arcward-flag-hub-catalog' {
  export interface FlagHubCatalogRecord {
    readonly name: string;
    readonly task: string;
    readonly turnsOn: string;
    readonly defaultEnabled?: boolean;
    readonly hub?: import('./flag-helpers.ts').FlagHubListing;
  }

  export const FLAG_HUB_CATALOG: readonly FlagHubCatalogRecord[];
}
