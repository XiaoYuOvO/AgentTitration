import { INITIAL_RUNTIME_PATHS } from "../../../contracts/src/service-config.js";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const artifact = new RegExp(`^${INITIAL_RUNTIME_PATHS.artifacts}/(${uuid})/${uuid}/${uuid}\\.(?:json|jpg|mkv)(?![\\s\\S])`, "u");

export function artifactCleanupTask(path: string): string | undefined {
  return artifact.exec(path)?.[1];
}
