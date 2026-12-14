# Log: Mount Shared-World Store Bridge in App (#6139)

- **Issue:** #6139 (`bug`, `size-M`, `found`)
- **Branch:** `antigravity/fix-6139-shared-world-store-bridge`

## Goal
Connect `createSharedWorldStoreBridge` in `apps/web/src/shared-world/boot.ts` (`store-bridge.ts`) to the real gameplay logs/stores so remote shared-world ops apply live, and dispose cleanly on teardown and ring switch with zero leaks.

## Work in Progress
- Claimed `#6139`, branched from `origin/main`, auditing `apps/web/src/shared-world/boot.ts`, `store-bridge.ts`, and callers.
