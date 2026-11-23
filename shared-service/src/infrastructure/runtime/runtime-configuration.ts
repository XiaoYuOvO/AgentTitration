import { createHash } from "node:crypto";
import type { PublishedLabRecords } from "../../application/service-catalog-query.js";
import { LayoutSchema } from "../../../../contracts/src/layout.js";
import { InitialInventoryViewSchema, SourceCatalogSchema } from "../../../../contracts/src/runtime-initialization.js";
import { INITIAL_RUNTIME_PATHS, ServiceConfigSchema } from "../../../../contracts/src/service-config.js";
import type { ServiceConfig } from "../../../../contracts/src/service-config.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { createEmptyTaskAcceptanceResources } from "../../../../contracts/src/task-acceptance-resources.js";
import type { TaskAcceptanceResources } from "../../../../contracts/src/task-acceptance-resources.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { cleaningWasteIds, validRuntimeCatalogReferences, validLayoutPositions } from "../../domain/runtime-data-references.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";
import { isPublicationFileMissing, readPublicationFile } from "../persistence/read-publication-file.js";
import { validateSimulationSnapshotInput } from "../simulation/snapshot-validation.js";
import { validateTaskAcceptanceResourcesInput } from "../simulation/task-resource-input.js";

export const RUNTIME_VISION_RESOURCES_PATH = "data/vision-resources.json";
export type RuntimeConfiguration = Readonly<{ config: ServiceConfig; snapshot: SimulationSnapshot; resources: TaskAcceptanceResources;
  catalog: PublishedLabRecords }>;
const configValidator = createValidator(ServiceConfigSchema), layoutValidator = createValidator(LayoutSchema);
const catalogValidator = createValidator(SourceCatalogSchema), inventoryValidator = createValidator(InitialInventoryViewSchema);
async function json(files: JournalReadPort, path: string): Promise<unknown> {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readPublicationFile(files, path)));
}
async function loadVisionResources(files: JournalReadPort): Promise<TaskAcceptanceResources> {
  let input: unknown;
  try { input = await json(files, RUNTIME_VISION_RESOURCES_PATH); }
  catch (cause) {
    if (isPublicationFileMissing(cause)) return createEmptyTaskAcceptanceResources();
    throw cause;
  }
  const checked = validateTaskAcceptanceResourcesInput(input);
  if (!checked.valid) throw new Error("Invalid runtime vision resources.");
  return checked.value;
}
export async function loadServiceSettings(files: JournalReadPort): Promise<ServiceConfig> {
  const config = configValidator(await json(files, INITIAL_RUNTIME_PATHS.config));
  if (!config.valid) throw new Error("Invalid runtime configuration.");
  const settings = config.value;
  if (settings.timeouts.vision_heartbeat_timeout_ms <= settings.timeouts.vision_heartbeat_interval_ms
    || settings.timeouts.mcp_wait_timeout_ms > settings.timeouts.max_client_wait_timeout_ms || settings.limits.page_default > settings.limits.page_max) {
    throw new Error("Invalid runtime limits.");
  }
  return settings;
}
export async function loadRuntimeConfiguration(files: JournalReadPort): Promise<RuntimeConfiguration> {
  const settings = await loadServiceSettings(files);
  const layout = layoutValidator(await json(files, settings.data.layout_path));
  const catalog = catalogValidator(await json(files, settings.data.catalog_path));
  const inventory = inventoryValidator(await json(files, settings.data.inventory_path));
  const simulation = validateSimulationSnapshotInput(await json(files, settings.data.simulation_snapshot_path));
  if (!layout.valid || !catalog.valid || !inventory.valid || !simulation.valid) throw new Error("Invalid runtime data.");
  if (!validLayoutPositions(layout.value, cleaningWasteIds(settings)) || !validRuntimeCatalogReferences(catalog.value, inventory.value, layout.value)) {
    throw new Error("Invalid runtime data references.");
  }
  const resources = await loadVisionResources(files);
  const hash = createHash("sha256").update(JSON.stringify(catalog.value)).digest("hex");
  const inventoryHash = createHash("sha256").update(JSON.stringify(inventory.value)).digest("hex");
  const layoutHash = createHash("sha256").update(hash).update(JSON.stringify(layout.value)).digest("hex");
  return { config: settings, snapshot: simulation.value, resources,
    catalog: {
      layout: { record: layout.value, hash: layoutHash, required_waste_ids: cleaningWasteIds(settings) },
      drugs: { rows: catalog.value.drugs, hash }, batches: { rows: catalog.value.batches, hash },
      sources: { rows: catalog.value.sources, hash }, inventory: { rows: inventory.value.inventories, hash: inventoryHash },
    } };
}
