// Direct worktree bootstraps must share the wrapper's writer gate (#5893).
// preResolution runs even on frozen installs, before pnpm relinks the store.
let shared;
let writer;
module.exports.hooks = {
  updateConfig(config) {
    shared = config.enableGlobalVirtualStore;
    return config;
  },
  async preResolution() {
    if (!shared) return;
    writer ??= import('./tools/check/src/gvs-install.ts').then(({ guardPnpmProcess }) =>
      guardPnpmProcess(),
    );
    await writer;
  },
};
