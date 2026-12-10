interface ImportMetaEnv {
  /** Build id for telemetry: a commit, or `dev` under the dev server (vite.config.ts). */
  readonly ARCWARD_BUILD: string;
  /** Full git commit SHA injected at build time for the `?` Help modal & `/health` parity. */
  readonly ARCWARD_BUILD_COMMIT: string;
  /** ISO-8601 build timestamp injected at build time. */
  readonly ARCWARD_BUILD_TIME: string;
}
