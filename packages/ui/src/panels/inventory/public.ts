// Public exports for packages/ui/src/panels/inventory (#1495, #2049).
export { type InventoryPanelHandle, mountInventoryPanel } from './panel.ts';
export {
  formatLoadBadge,
  formatWeightKg,
  INVENTORY_ACTION_EVENT,
  INVENTORY_FLAG,
  INVENTORY_HUD_EVENT,
  INVENTORY_READY_EVENT,
  type InventoryActionDetail,
  type InventoryActionKind,
  type InventoryHudDetail,
  type InventoryItemKind,
  type InventoryRecipeInput,
  type InventoryRecipeStatus,
  type InventorySlot,
  normalizeInventoryHudDetail,
  UI_INVENTORY_KIND_LABELS,
  UI_INVENTORY_KINDS,
} from './types.ts';
