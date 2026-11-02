import { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import { PublicationReadStatus } from "../persistence/publication-types.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";
import { loadRuntimeConfiguration } from "./runtime-configuration.js";
import { verifyRuntimeCredentials } from "./initial-credentials.js";

export async function inspectInitializedRuntime(files: JournalReadPort): Promise<boolean> {
  try {
    const { config: settings, snapshot } = await loadRuntimeConfiguration(files);
    await verifyRuntimeCredentials(files);
    const reader = new PublishedJournalReader(files, 1), loaded = await reader.read();
    if (loaded.status !== PublicationReadStatus.VerifiedPrefix || !reader.readDevice(settings.data.simulation_device_id)) return false;
    return snapshot.sources.every(source => {
      const entry = reader.readInventory(source.source_id);
      return entry !== null && entry.value.batch_id === source.batch_id;
    });
  } catch { return false; }
}
