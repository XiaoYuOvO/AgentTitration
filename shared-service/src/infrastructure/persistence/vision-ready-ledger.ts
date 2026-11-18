import { EntityKind } from "../../../../contracts/src/common.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { WriteRejectionCode, WriteStatus } from "../../../../contracts/src/journal.js";
import type { DurableReceipt, WriteResult } from "../../../../contracts/src/journal.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { VisionReadyObservationDraftSchema } from "../../../../contracts/src/vision-ready-observation.js";
import type { SavedVisionReady, VisionReadyObservationDraft } from "../../../../contracts/src/vision-ready-observation.js";
import type { VisionReady } from "../../../../contracts/src/vision-session.js";
import { TitrationVisionContext } from "../../application/actions/titration-vision-context.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";

export enum VisionObservationPreparationStatus { Prepared = "prepared" }
export type PreparedVisionObservation = Readonly<{ status: VisionObservationPreparationStatus.Prepared; draft: VisionReadyObservationDraft; publish(receipt: DurableReceipt): void }>;
const validDraft = createValidator(VisionReadyObservationDraftSchema);
type Entities = ReadonlyMap<string, SimulationBusinessEntity>;
function draftFor(ready: VisionReady): VisionReadyObservationDraft {
  const binding = ready.binding;
  const checked = validDraft({ event_type: JournalEventType.VisionReadyObserved, correlation: { task_id: binding.task_id,
    action_id: binding.action_id, vision_session_id: binding.vision_session_id }, payload: { ready } });
  if (!checked.valid || !ready.camera_ready || !ready.model_ready) throw new Error("Invalid vision readiness observation.");
  return immutableCopy(checked.value);
}
function matchesEntities(entities: Entities, ready: VisionReady, service_instance_id: string): boolean {
  const binding = ready.binding, task = entities.get(`task/${binding.task_id}`), device = entities.get(`device/${binding.device_id}`);
  if (task?.entity_kind !== EntityKind.Task || device?.entity_kind !== EntityKind.Device) return false;
  const context = TitrationVisionContext.create({ task, device });
  return sameValue(binding, context.binding(service_instance_id, binding.binding_id, binding.connection_id));
}
export class VisionReadyLedger {
  private observations = new Map<string, SavedVisionReady>();
  private latest = new Map<string, string>();
  read(binding_id: string): SavedVisionReady | null { const value = this.observations.get(binding_id); return value ? structuredClone(value) : null; }
  readLatest(task_id: string): SavedVisionReady | null { const binding = this.latest.get(task_id); return binding === undefined ? null : this.read(binding); }
  fork(): VisionReadyLedger {
    const copy = new VisionReadyLedger(); copy.observations = new Map([...this.observations].map(([key, value]) => [key, immutableCopy(value)]));
    copy.latest = new Map(this.latest); return copy;
  }
  prepare(entities: Entities, ready: VisionReady, service_instance_id: string): PreparedVisionObservation | WriteResult {
    try {
      const draft = draftFor(ready);
      if (!matchesEntities(entities, draft.payload.ready, service_instance_id)) throw new Error("Vision readiness does not match current entities and service.");
      const prior = this.observations.get(ready.binding.binding_id);
      if (prior !== undefined) return sameValue(prior.ready, draft.payload.ready) ? { status: WriteStatus.Durable, receipt: prior.receipt }
        : { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Vision binding already has a different observation." };
      return { status: VisionObservationPreparationStatus.Prepared, draft, publish: receipt => {
        const saved = immutableCopy({ ready: draft.payload.ready, receipt }); this.observations.set(saved.ready.binding.binding_id, saved);
        this.latest.set(saved.ready.binding.task_id, saved.ready.binding.binding_id);
      } };
    } catch (error) { return { status: WriteStatus.Rejected, code: WriteRejectionCode.Validation,
      message: error instanceof Error ? error.message : "Invalid vision readiness observation." }; }
  }
  replay(entities: Entities, draft: VisionReadyObservationDraft, receipt: DurableReceipt, service_instance_id: string): void {
    const prepared = this.prepare(entities, draft.payload.ready, service_instance_id);
    if (prepared.status !== VisionObservationPreparationStatus.Prepared || !sameValue(prepared.draft, draft)) throw new Error("Vision observation does not match its verified prefix.");
    prepared.publish(receipt);
  }
}
