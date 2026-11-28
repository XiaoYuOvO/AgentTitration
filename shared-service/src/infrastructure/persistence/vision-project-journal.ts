import { createHash } from "node:crypto";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { VisionProjectCommitRecordSchema } from "../../../../contracts/src/vision-project-create.js";
import type { VisionProjectContent } from "../../../../contracts/src/vision-project.js";
import { canonicalJson } from "./canonical-json.js";
import { JournalEventValidator } from "./journal-codec.js";

export function projectContentHash(content: VisionProjectContent): string {
  return createHash("sha256").update(canonicalJson(content), "utf8").digest("hex");
}

export class VisionProjectEventValidator extends JournalEventValidator<JournalEventType.VisionProjectCommitted> {
  override readonly event_type = JournalEventType.VisionProjectCommitted;
  private readonly validateRecord = createValidator(VisionProjectCommitRecordSchema);
  override validate(input: unknown) {
    return this.validateRecord(input);
  }
}
