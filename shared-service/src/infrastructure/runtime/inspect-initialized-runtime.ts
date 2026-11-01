import { LayoutSchema } from "../../../../contracts/src/layout.js";
import { InitialInventoryViewSchema, SourceCatalogSchema } from "../../../../contracts/src/runtime-initialization.js";
import { INITIAL_RUNTIME_PATHS, ServiceConfigSchema } from "../../../../contracts/src/service-config.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { validRuntimeCatalogReferences, validRuntimeLayoutReferences } from "../../domain/runtime-data-references.js";
import { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import { PublicationReadStatus } from "../persistence/publication-types.js";
import { readPublicationFile } from "../persistence/read-publication-file.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";
import { validateSimulationSnapshotInput } from "../simulation/snapshot-validation.js";
import { verifyRuntimeCredentials } from "./initial-credentials.js";

const configValidator = createValidator(ServiceConfigSchema), layoutValidator = createValidator(LayoutSchema);
const catalogValidator = createValidator(SourceCatalogSchema), inventoryValidator = createValidator(InitialInventoryViewSchema);
async function json(files: JournalReadPort, path: string): Promise<unknown> {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readPublicationFile(files, path)));
}
export async function inspectInitializedRuntime(files: JournalReadPort): Promise<boolean> {
  try {
    const config = configValidator(await json(files, INITIAL_RUNTIME_PATHS.config));
    if (!config.valid) return false;
    const layout = layoutValidator(await json(files, config.value.data.layout_path));
    const catalog = catalogValidator(await json(files, config.value.data.catalog_path));
    const inventory = inventoryValidator(await json(files, config.value.data.inventory_path));
    const simulation = validateSimulationSnapshotInput(await json(files, config.value.data.simulation_snapshot_path));
    if (!layout.valid || !catalog.valid || !inventory.valid || !simulation.valid) return false;
    if (!validRuntimeLayoutReferences(config.value, layout.value) || !validRuntimeCatalogReferences(catalog.value, inventory.value, layout.value)) return false;
    const settings = config.value;
    if (settings.timeouts.vision_heartbeat_timeout_ms <= settings.timeouts.vision_heartbeat_interval_ms
      || settings.timeouts.mcp_wait_timeout_ms > settings.timeouts.max_client_wait_timeout_ms || settings.limits.page_default > settings.limits.page_max) return false;
    await verifyRuntimeCredentials(files);
    const reader = new PublishedJournalReader(files, 1), loaded = await reader.read();
    if (loaded.status !== PublicationReadStatus.VerifiedPrefix || !reader.readDevice(settings.data.simulation_device_id)) return false;
    return simulation.value.sources.every(source => {
      const entry = reader.readInventory(source.source_id);
      return entry !== null && entry.value.batch_id === source.batch_id;
    });
  } catch { return false; }
}
