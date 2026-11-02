import { LayoutSchema } from "../../../../contracts/src/layout.js";
import { InitialInventoryViewSchema, SourceCatalogSchema } from "../../../../contracts/src/runtime-initialization.js";
import { INITIAL_RUNTIME_PATHS, ServiceConfigSchema } from "../../../../contracts/src/service-config.js";
import type { ServiceConfig } from "../../../../contracts/src/service-config.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { validRuntimeCatalogReferences, validRuntimeLayoutReferences } from "../../domain/runtime-data-references.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";
import { readPublicationFile } from "../persistence/read-publication-file.js";
import { validateSimulationSnapshotInput } from "../simulation/snapshot-validation.js";

export type RuntimeConfiguration = Readonly<{ config: ServiceConfig; snapshot: SimulationSnapshot }>;
const configValidator = createValidator(ServiceConfigSchema), layoutValidator = createValidator(LayoutSchema);
const catalogValidator = createValidator(SourceCatalogSchema), inventoryValidator = createValidator(InitialInventoryViewSchema);
async function json(files: JournalReadPort, path: string): Promise<unknown> {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readPublicationFile(files, path)));
}
export async function loadRuntimeConfiguration(files: JournalReadPort): Promise<RuntimeConfiguration> {
  const config = configValidator(await json(files, INITIAL_RUNTIME_PATHS.config));
  if (!config.valid) throw new Error("Invalid runtime configuration.");
  const layout = layoutValidator(await json(files, config.value.data.layout_path));
  const catalog = catalogValidator(await json(files, config.value.data.catalog_path));
  const inventory = inventoryValidator(await json(files, config.value.data.inventory_path));
  const simulation = validateSimulationSnapshotInput(await json(files, config.value.data.simulation_snapshot_path));
  if (!layout.valid || !catalog.valid || !inventory.valid || !simulation.valid) throw new Error("Invalid runtime data.");
  if (!validRuntimeLayoutReferences(config.value, layout.value) || !validRuntimeCatalogReferences(catalog.value, inventory.value, layout.value)) {
    throw new Error("Invalid runtime data references.");
  }
  const settings = config.value;
  if (settings.timeouts.vision_heartbeat_timeout_ms <= settings.timeouts.vision_heartbeat_interval_ms
    || settings.timeouts.mcp_wait_timeout_ms > settings.timeouts.max_client_wait_timeout_ms || settings.limits.page_default > settings.limits.page_max) {
    throw new Error("Invalid runtime limits.");
  }
  return { config: settings, snapshot: simulation.value };
}
