import { sourceReferenceIssue } from "./lab-source-validation.js";
import type { Layout } from "../../../contracts/src/layout.js";
import { fieldHoleArrays, validHoleArrays } from "../../../contracts/src/layout-fixtures.js";
import type { InitialInventoryView, SourceCatalog } from "../../../contracts/src/runtime-initialization.js";
import type { ServiceConfig } from "../../../contracts/src/service-config.js";

export function layoutRecordCount(row: Layout): number {
  return 1 + row.camera_positions.length + row.targets.length + row.waste_positions.length + Object.keys(row.fixed_source_bindings).length;
}
export function cleaningWasteIds(config: ServiceConfig): string[] {
  return [config.actions.pre_clean, config.actions.post_clean, config.actions.standalone_clean].map(strategy => strategy.waste_id);
}
export function validLayoutPositions(layout: Layout, requiredWasteIds: readonly string[]): boolean {
  const cameras = new Set(layout.camera_positions.map(item => item.camera_position_id.toLowerCase()));
  const wastes = new Set(layout.waste_positions.map(item => item.waste_id.toLowerCase()));
  const targets = new Set(layout.targets.map(item => item.tube_id));
  if (layout.hole_arrays && !validHoleArrays(layout.hole_arrays, targets)) return false;
  if (cameras.size !== layout.camera_positions.length || wastes.size !== layout.waste_positions.length || targets.size !== layout.targets.length) return false;
  if (layout.targets.some(target => !cameras.has(target.camera_position_id.toLowerCase()))) return false;
  const use = layout.fixture_use;
  if (use) {
    const { platform, rack } = layout.hole_arrays ?? fieldHoleArrays;
    const inPlatform = (h: { x: number; y: number }) => h.x < platform.rows && h.y < platform.columns;
    const keys = new Set(use.liquids.map(h => h.x + "," + h.y));
    const notes = new Set(use.tube_notes.map(row => row.tube_id));
    if (keys.size !== use.liquids.length || !use.liquids.every(inPlatform) ||
      (use.waste && (!inPlatform(use.waste) || keys.has(use.waste.x + "," + use.waste.y))) ||
      notes.size !== use.tube_notes.length || !use.tube_notes.every(row => row.tube_id < rack.holes && targets.has(row.tube_id))) return false;
  }
  return requiredWasteIds.every(id => wastes.has(id.toLowerCase()));
}
export function validRuntimeCatalogReferences(catalog: SourceCatalog, inventory: InitialInventoryView, layout: Layout): boolean {
  const sources = new Map(catalog.sources.map(source => [source.source_id.toLowerCase(), source]));
  const inventories = new Map(inventory.inventories.map(entry => [entry.source_id.toLowerCase(), entry]));
  const drugs = new Set(catalog.drugs.map(drug => drug.drug_id.toLowerCase())), batches = new Set(catalog.batches.map(batch => batch.batch_id.toLowerCase()));
  if (sources.size !== catalog.sources.length || inventories.size !== inventory.inventories.length || sources.size !== inventories.size) return false;
  if ([...sources.keys()].some(id => !inventories.has(id))) return false;
  if (drugs.size !== catalog.drugs.length || batches.size !== catalog.batches.length) return false;
  if (catalog.batches.some(batch => !drugs.has(batch.drug_id.toLowerCase()))) return false;
  return sourceReferenceIssue(catalog.sources, batches, inventories, layout) === null;
}
