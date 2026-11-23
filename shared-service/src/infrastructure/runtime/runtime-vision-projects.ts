import type { VisionProjectParent, VisionProjectCommitDraft } from "../../../../contracts/src/vision-project-create.js";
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

  latest(id: string): VisionProjectParent | undefined {
    const published = this.writer.latestVisionProject(id);
    if (published) return published;
    let latest: VisionProjectParent | undefined;
    for (const row of this.baseline.projects) {
      if (row.vision_project_id.toLowerCase() === id && (!latest || row.vision_project_version > latest.version)) {
        latest = { version: row.vision_project_version, content_hash: row.content_hash };
      }
    }
    return latest;
  }
  create(input: VisionProjectCreateCommand, authorized: () => boolean) {
    const id = randomUUID();
    return this.save(input, id, 1, () => authorized() && !this.latest(id));
  }
  newVersion(input: VisionProjectCreateCommand, id: string, parent: VisionProjectParent, authorized: () => boolean) {
    return this.save(input, id, parent.version + 1, () => {
      const latest = this.latest(id);
      return authorized() && latest?.version === parent.version && latest.content_hash === parent.content_hash;
    }, parent);
  }
  private async save<V extends number>(input: VisionProjectCreateCommand, vision_project_id: string, vision_project_version: V,
    authorized: () => boolean, parent?: VisionProjectParent) {
    const { content, purpose, request_id, reason, authorization_source } = input;
    const project = { vision_project_id, vision_project_version, content_hash: projectContentHash(content), content };
    const payload: VisionProjectCommitDraft["payload"] = parent ? { project, parent, reason, authorization_source }
      : { project: { ...project, vision_project_version: 1 }, reason, authorization_source };
    const result = await this.writer.recordVisionProject({ event_type: JournalEventType.VisionProjectCommitted, correlation: { purpose, request_id }, payload }, authorized);
    return { result, project: { vision_project_id, vision_project_version, content_hash: project.content_hash,
      path: `/v1/vision/projects/${vision_project_id}/versions/${vision_project_version}` } };
  }
}
