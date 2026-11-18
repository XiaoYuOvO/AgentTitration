import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { VisionReadyObservationRecordSchema } from "../../../../contracts/src/vision-ready-observation.js";
import { JournalEventValidator } from "./journal-codec.js";

enum VisionRecordIssue { BindingMismatch = "vision_ready_binding_mismatch" }
export class VisionReadyEventValidator extends JournalEventValidator<JournalEventType.VisionReadyObserved> {
  override readonly event_type = JournalEventType.VisionReadyObserved;
  private readonly validator = createValidator(VisionReadyObservationRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input); if (!checked.valid) return checked;
    const record = checked.value, binding = record.payload.ready.binding, correlation = record.correlation;
    if (record.service_instance_id !== binding.service_instance_id || correlation.task_id !== binding.task_id
      || correlation.action_id !== binding.action_id || correlation.vision_session_id !== binding.vision_session_id) return {
        valid: false as const, issues: [{ path: "/payload/ready/binding", code: VisionRecordIssue.BindingMismatch, message: "Vision ready header and binding identities differ." }],
      };
    return checked;
  }
}
