import { randomUUID } from "node:crypto";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { TaskAcceptanceResources } from "../../../../contracts/src/task-acceptance-resources.js";
import type { VisionProjectCreateCommand, VisionProjectWritePort } from "../../ports/vision-projects.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { projectContentHash } from "../persistence/vision-project-journal.js";

export class RuntimeVisionProjects implements VisionProjectWritePort {
  constructor(private readonly baseline: TaskAcceptanceResources, private readonly writer: AuthoritativeJournalStore) {}

  resources(): TaskAcceptanceResources {
    return { ...this.baseline, projects: [...this.baseline.projects, ...this.writer.readVisionProjects()] };
  }

  async create(input: VisionProjectCreateCommand, authorized: () => boolean) {
    const vision_project_id = randomUUID();
    const { content, purpose, request_id, reason, authorization_source } = input;
    const project = { vision_project_id, vision_project_version: 1 as const, content_hash: projectContentHash(content), content };
    const result = await this.writer.recordVisionProject({ event_type: JournalEventType.VisionProjectCommitted,
      correlation: { purpose, request_id }, payload: { project, reason, authorization_source } }, authorized);
    return { result, project: { vision_project_id, vision_project_version: project.vision_project_version,
      content_hash: project.content_hash, path: `/v1/vision/projects/${vision_project_id}/versions/1` } };
  }
}
