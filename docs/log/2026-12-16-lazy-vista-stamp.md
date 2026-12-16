# 2026-12-16 — Lazy-load vista-hunts postcard stamping (`#6850`, Refs `#5374`)

## Summary

Deferred `drawVistaStamp` (`apps/web/src/vista-hunts/stamp.ts`) out of the cold-boot `boot-features` bundle so Canvas 2D postcard stamping is only fetched when a vista postcard is solved or exported.

## Changes

1. **`apps/web/src/vista-hunts/model.ts` & `stamp.ts`:**
   - Moved pure `vistaPostcardFilename` into `model.ts` (and re-exported it from `stamp.ts` for backwards compatibility), keeping synchronous `beforeDetail.filename` population intact without statically importing `stamp.ts`.
2. **`apps/web/src/vista-hunts/boot.ts` (`591` LOC):**
   - Replaced static `import { drawVistaStamp, vistaPostcardFilename } from './stamp.ts'` with cached lazy loader `loadStamp()` wrapped in `safeLazyImport` -> `reportLazyImportError`, also protecting `../postcard/worker-capture.ts` and `../photo-mode/postcard.ts` dynamic imports.
   - Preloads `stamp.ts` when Photo Mode activates (`PHOTO_MODE_EVENT` `active: true`) and awaits `loadStamp()` inside the shared async `makeStampDecorator` used by both `savePostcard` (`takePhoto()`) and `onPhotoBeforeCompose`.
3. **`apps/web/src/photo-mode/events.ts` & `apps/web/src/photo-mode/postcard.ts`:**
   - Widened `PhotoPostcardDecorator` return type to `void | Promise<void>` and awaited `decorate(ctx2d, target.width, target.height)` inside `exportPhotoPostcard` so asynchronous lazy decorators resolve before PNG composition without altering caller event timing.
4. **`apps/web/dev/rolldown-chunks.ts`:**
   - Excluded `vista-hunts/stamp.ts` from `DEFAULT_MAIN_BOOT_RE` (`MAIN_BOOT_FEATURES_GROUP`) so Rolldown splits `stamp.ts` into its own lazy chunk instead of pulling it back into `boot-features-*.js`.
5. **Tests:**
   - `apps/web/src/vista-hunts/boot.test.ts`: verified `boot.ts` has no static import of `./stamp.ts` and that `takePhoto()` via `attachVistaHunts` dynamically loads `stamp.ts` and draws the stamp on solve.
   - `apps/web/src/photo-mode/photo-mode.test.ts`: verified `exportPhotoPostcard` awaits async `PhotoPostcardDecorator` callbacks before composing.
   - `apps/web/vite.config.test.ts`: pinned `boot-features` exclusion of `vista-hunts/stamp.ts` alongside inclusion of `vista-hunts/{boot,model,ui}.ts`.

## Measurements (`pnpm --filter @arcward/web build`)

- **Before (`boot-features-C0I5YKEO.js`):** `180,841 B` raw / `56,429 B` Node gzip (`180.84 kB` / `56.98 kB` Vite gzip)
- **After (`boot-features-Zm0q-4Ct.js`):** `179,894 B` raw / `56,116 B` Node gzip (`179.89 kB` / `56.65 kB` Vite gzip)
- **Delta:** `-947 B` raw (`-0.95 kB`) / `-313 B` Node gzip (`-0.33 kB` Vite gzip)
- **Lazy chunk emitted (`stamp-CJdN3kJX.js`):** `1,302 B` raw / `650 B` Node gzip

## Checks (Stage-1 Off-GPU)

- `pnpm --filter @arcward/web exec biome check` on touched files
- `pnpm --filter @arcward/web typecheck`
- `pnpm --filter @arcward/web test:node`
- `node tools/check/src/cli.ts --strict --browser=none`
