import { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import { PublicationReadStatus } from "../persistence/publication-types.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";
import { publishedLabCatalog } from "./runtime-lab-catalog.js";
import { loadRuntimeConfiguration } from "./runtime-configuration.js";
import { verifyRuntimeCredentials } from "./initial-credentials.js";

import type { CredentialAuthority } from "../../service/credentials.js";

type FieldBinding = Readonly<{ device_id: string; instance_id: string }>;
export async function inspectInitializedRuntime(files: JournalReadPort, authority?: CredentialAuthority, expectedField?: boolean,
  expectedBinding?: FieldBinding): Promise<boolean> {
  try {
    const { config: settings, snapshot, catalog } = await loadRuntimeConfiguration(files);
    if (!authority) await verifyRuntimeCredentials(files);
    const reader = new PublishedJournalReader(files, 1), loaded = await reader.read();
    const device = reader.readDevice(settings.data.simulation_device_id)?.value;
    if (loaded.status !== PublicationReadStatus.VerifiedPrefix || !device || device.mock === snapshot.hardware_verified
      || (expectedField !== undefined && expectedField !== snapshot.hardware_verified)
      || (!device.mock && (!snapshot.hardware_verified || device.device_id !== snapshot.device_id
        || snapshot.instance_id !== settings.serial.device_instance_id
        || (expectedBinding !== undefined && (snapshot.device_id !== expectedBinding.device_id || snapshot.instance_id !== expectedBinding.instance_id))))) return false;
    if (snapshot.layout.layout_id.toLowerCase() === catalog.layout.record.layout_id.toLowerCase()) {
      publishedLabCatalog(catalog, reader.readLabCatalog(), id => reader.readInventory(id));
      return true;
    }
    return snapshot.sources.every(source => {
      const entry = reader.readInventory(source.source_id);
      return entry !== null && entry.value.batch_id === source.batch_id;
    });
  } catch { return false; }
}
