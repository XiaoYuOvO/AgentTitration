import { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import { PublicationReadStatus } from "../persistence/publication-types.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";
import { loadRuntimeConfiguration } from "./runtime-configuration.js";
import { verifyRuntimeCredentials } from "./initial-credentials.js";

import type { CredentialAuthority } from "../../service/credentials.js";

export async function inspectInitializedRuntime(files: JournalReadPort, authority?: CredentialAuthority, expectedField?: boolean, expectedHash?: string): Promise<boolean> {
  try {
    const { config: settings, snapshot } = await loadRuntimeConfiguration(files);
    if (!authority) await verifyRuntimeCredentials(files);
    const reader = new PublishedJournalReader(files, 1), loaded = await reader.read();
    const device = reader.readDevice(settings.data.simulation_device_id)?.value;
    if (loaded.status !== PublicationReadStatus.VerifiedPrefix || !device || device.mock === snapshot.hardware_verified
      || (expectedField !== undefined && expectedField !== snapshot.hardware_verified)
      || (!device.mock && (device.snapshot_hash !== snapshot.content_hash || (expectedHash !== undefined && expectedHash !== device.snapshot_hash)))) return false;
    return snapshot.sources.every(source => {
      const entry = reader.readInventory(source.source_id);
      return entry !== null && entry.value.batch_id === source.batch_id;
    });
  } catch { return false; }
}
