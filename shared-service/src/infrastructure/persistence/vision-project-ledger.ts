import { Type } from "@sinclair/typebox";
import { VisionProjectParentSchema, type VisionProjectParent } from "../../../../contracts/src/vision-project-create.js";
import { VisionProjectSnapshotSchema, type VisionProjectSnapshot } from "../../../../contracts/src/vision-project.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { projectContentHash } from "./vision-project-journal.js";

type Entry = VisionProjectSnapshot & { readonly parent?: VisionProjectParent };
const validateEntry = createValidator(Type.Object({ ...VisionProjectSnapshotSchema.properties, parent: Type.Optional(VisionProjectParentSchema) }, { additionalProperties: false }));
const keyOf = (id: string, version: number) => version === 1 ? id.toLowerCase() : id.toLowerCase() + "/" + version;

function matchesRoot(entry: Entry, fixed: VisionProjectSnapshot | undefined) {
  if (!entry.parent) return fixed === undefined;
  return fixed?.vision_project_version === entry.parent.version && fixed.content_hash === entry.parent.content_hash &&
    projectContentHash(fixed.content) === entry.parent.content_hash;
}

export class VisionProjectLedger {
  private readonly entries = new Map<string, Entry>();
  private readonly latest = new Map<string, Entry>();

  latestVersion(id: string): VisionProjectParent | undefined {
    const row = this.latest.get(id.toLowerCase());
    return row && { version: row.vision_project_version, content_hash: row.content_hash };
  }

  accepts(project: VisionProjectSnapshot, parent?: VisionProjectParent) {
    const previous = this.latest.get(project.vision_project_id.toLowerCase());
    if (!parent) return previous === undefined && project.vision_project_version === 1;
    return project.vision_project_version === parent.version + 1 &&
      (!previous || (previous.vision_project_version === parent.version && previous.content_hash === parent.content_hash));
  }

  publish(project: VisionProjectSnapshot, parent?: VisionProjectParent) {
    if (!this.accepts(project, parent)) throw new Error("视觉项目版本链无效。");
    const entry = structuredClone({ ...project, ...(parent && { parent }) });
    this.entries.set(keyOf(project.vision_project_id, project.vision_project_version), entry);
    this.latest.set(project.vision_project_id.toLowerCase(), entry);
  }

  matchesBaseline(baseline: readonly VisionProjectSnapshot[]) {
    const roots = new Map<string, VisionProjectSnapshot>();
    for (const project of baseline) {
      const id = project.vision_project_id.toLowerCase(), prior = roots.get(id);
      if (!prior || project.vision_project_version > prior.vision_project_version) roots.set(id, project);
    }
    const seen = new Set<string>();
    for (const entry of this.entries.values()) {
      const id = entry.vision_project_id.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      if (!matchesRoot(entry, roots.get(id))) return false;
    }
    return true;
  }

  read(): readonly VisionProjectSnapshot[] {
    return structuredClone([...this.entries.values()].map(({ parent: _parent, ...project }) => project));
  }
  checkpoint() { return [...this.entries]; }
  copy() {
    const copy = new VisionProjectLedger();
    for (const [key, entry] of this.entries) copy.entries.set(key, entry);
    for (const [key, entry] of this.latest) copy.latest.set(key, entry);
    return copy;
  }
  static restore(saved: ReturnType<VisionProjectLedger["checkpoint"]>) {
    const ledger = new VisionProjectLedger();
    for (const [key, raw] of saved) {
      const checked = validateEntry(raw);
      if (!checked.valid) throw new Error("视觉项目维护基线无效。");
      const { parent, ...project } = checked.value;
      if (key !== keyOf(project.vision_project_id, project.vision_project_version) || projectContentHash(project.content) !== project.content_hash) {
        throw new Error("视觉项目维护基线身份或摘要无效。");
      }
      ledger.publish(project, parent);
    }
    return ledger;
  }
}
