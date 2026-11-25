import { isAbsolute } from "node:path";
import { LocalServiceClientCode, LocalServiceClientError } from "../../shared-service/src/infrastructure/client/local-service-client.js";
import { LabDataApplication } from "../src/lab-data/application.js";
import { connectManagement, connectMcp } from "../src/service-client.js";

type HostContext = { provide(name: "labData", service: LabDataApplication): unknown };

export function apply(ctx: HostContext, config: { runtime_directory?: string } = {}): void {
  const runtime = config.runtime_directory;
  ctx.provide("labData", new LabDataApplication(async () => {
    if (!runtime || !isAbsolute(runtime)) throw new LocalServiceClientError(LocalServiceClientCode.DirectoryUnavailable);
    return connectMcp(runtime);
  }, runtime, async () => {
    if (!runtime || !isAbsolute(runtime)) throw new LocalServiceClientError(LocalServiceClientCode.DirectoryUnavailable);
    return connectManagement(runtime);
  }));
}
