import type { Layout } from "../../../contracts/src/layout.js";
import type { InitialInventoryView, SourceCatalog } from "../../../contracts/src/runtime-initialization.js";
import type { ServiceConfig } from "../../../contracts/src/service-config.js";

export function cleaningWasteIds(config: ServiceConfig): string[] {
  return [config.actions.pre_clean, config.actions.post_clean, config.actions.standalone_clean].map(strategy => strategy.waste_id);
}
export function validLayoutPositions(layout: Layout, requiredWasteIds: readonly string[]): boolean {
  const cameras = new Set(layout.camera_positions.map(item => item.camera_position_id.toLowerCase()));
  const wastes = new Set(layout.waste_positions.map(item => item.waste_id.toLowerCase()));
  const targets = new Set(layout.targets.map(item => item.tube_id));
  if (cameras.size !== layout.camera_positions.length || wastes.size !== layout.waste_positions.length || targets.size !== layout.targets.length) return false;
  if (layout.targets.some(target => !cameras.has(target.camera_position_id.toLowerCase()))) return false;
  return requiredWasteIds.every(id => wastes.has(id.toLowerCase()));
}
export function validLayoutBindings(layout: Layout, sources: SourceCatalog["sources"]): boolean {
  const active = new Set(sources.filter(row => row.active).map(row => row.source_id.toLowerCase()));
  return Object.values(layout.fixed_source_bindings).every(id => active.has(id.toLowerCase()));
}
export function validRuntimeCatalogReferences(catalog: SourceCatalog, inventory: InitialInventoryView, layout: Layout): boolean {
  const sources = new Map(catalog.sources.map(source => [source.source_id, source]));
  const inventories = new Set(inventory.inventories.map(entry => entry.source_id));
  const drugs = new Set(catalog.drugs.map(drug => drug.drug_id)), batches = new Set(catalog.batches.map(batch => batch.batch_id));
  if (sources.size !== catalog.sources.length || inventories.size !== inventory.inventories.length || sources.size !== inventories.size) return false;
  if ([...sources.keys()].some(id => !inventories.has(id))) return false;
  if (drugs.size !== catalog.drugs.length || batches.size !== catalog.batches.length) return false;
  if (catalog.batches.some(batch => !drugs.has(batch.drug_id))) return false;
  if (catalog.sources.some(source => source.batch_id !== null && !batches.has(source.batch_id))) return false;
  return validLayoutBindings(layout, catalog.sources);
}
