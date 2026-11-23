import type { ClientPurpose } from "../../../contracts/src/common.js";
import type { WriteResult } from "../../../contracts/src/journal.js";
import type { VisionProjectContent } from "../../../contracts/src/vision-project.js";
import type { VisionProjectCreateInput, VisionProjectCreated, VisionProjectSaved, VisionProjectParent } from "../../../contracts/src/vision-project-create.js";

export type VisionProjectCreateCommand = Readonly<{
  purpose: ClientPurpose.Mcp | ClientPurpose.Management;
  request_id: string;
  content: VisionProjectContent;
  reason: VisionProjectCreateInput["reason"];
  authorization_source: VisionProjectCreateInput["authorization_source"];
}>;

export interface VisionProjectWritePort {
  latest(id: string): VisionProjectParent | undefined;
  newVersion(input: VisionProjectCreateCommand, id: string, parent: VisionProjectParent, authorized: () => boolean): Promise<Readonly<{ project: VisionProjectSaved; result: WriteResult }>>;
  create(input: VisionProjectCreateCommand, authorized: () => boolean): Promise<Readonly<{ project: VisionProjectCreated; result: WriteResult }>>;
}
