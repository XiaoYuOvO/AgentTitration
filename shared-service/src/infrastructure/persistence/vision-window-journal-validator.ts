import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { VisionWindowRecordSchema } from "../../../../contracts/src/vision-window-commit.js";
import { JournalEventValidator } from "./journal-codec.js";

enum VisionWindowRecordIssue { BindingMismatch = "vision_window_binding_mismatch" }
export class VisionWindowEventValidator extends JournalEventValidator<JournalEventType.VisionContextCommitted> {
  override readonly event_type = JournalEventType.VisionContextCommitted;
  private readonly validator = createValidator(VisionWindowRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input); if (!checked.valid) return checked;
    const record = checked.value, binding = record.payload.binding;
    if (record.service_instance_id !== binding.service_instance_id || record.correlation.task_id !== binding.task_id
      || record.correlation.action_id !== binding.action_id || record.correlation.vision_session_id !== binding.vision_session_id) return {
        valid: false as const, issues: [{ path: "/payload/binding", code: VisionWindowRecordIssue.BindingMismatch, message: "Vision window header and binding identities differ." }],
      };
    return checked;
  }
}
