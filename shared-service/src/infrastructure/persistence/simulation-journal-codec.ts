import { FieldHandoverRecordSchema } from "../../../../contracts/src/field-handover.js";
import { CalibrationEvidenceRecordSchema } from "../../../../contracts/src/calibration-disposition.js";
import { FieldInitializationRecordSchema } from "../../../../contracts/src/simulation-commit.js";
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import type { SimulationBusinessRecordSchema } from "../../../../contracts/src/simulation-commit.js";
import { TitrationInspectionRecordSchema, TitrationIntakeRecordSchema, TitrationTargetRecordSchema, TitrationRefillRecordSchema, TitrationFinalReviewStartRecordSchema, TitrationFinalReviewResolutionRecordSchema, TitrationResidueRecordSchema, TitrationCompletionRecordSchema, TitrationUnknownDoseRecordSchema, TitrationVisionWindowPauseRecordSchema, TitrationDispositionRecordSchema, TitrationCleanCycleRecordSchema, TitrationVisionControlRecordSchema, TitrationLifecycleOperation } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { createTitrationLifecycleValidator } from "./titration-lifecycle-validation.js";
import { VisionArtifactRecordSchema } from "../../../../contracts/src/vision-artifact.js";
import { VisionResultRecordSchema } from "../../../../contracts/src/vision-result.js";
import { VisionReadyEventValidator } from "./vision-ready-journal-validator.js";
import { VisionProjectEventValidator } from "./vision-project-journal.js";
import { LabExportRecordSchema } from "../../../../contracts/src/lab-data-export.js";
import { LabPartRecordSchema, LabSealRecordSchema, LabCommitRecordSchema } from "../../../../contracts/src/lab-data-commit.js";
import { ReconciliationSubmitRecordSchema } from "../../../../contracts/src/reconciliation-submit.js";
import { VisionWindowEventValidator } from "./vision-window-journal-validator.js";
import { StartupInspectionRecordSchema, StartupArmReserveRecordSchema, StartupArmSettleRecordSchema, StartupPreparationReserveRecordSchema, StartupPreparationSettleRecordSchema } from "../../../../contracts/src/startup-lifecycle-commit.js";
import { createStartupLifecycleValidator } from "./startup-lifecycle-validation.js";
import { DropwiseLifecycleOperation } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
import { DropwiseInspectionRecordSchema, DropwiseIntakeRecordSchema, DropwiseTargetRecordSchema, DropwiseBatchFinishRecordSchema, DropwiseNextPortionRecordSchema, DropwisePostCleanCycleRecordSchema, DropwiseCompletionRecordSchema, DropwiseDispositionRecordSchema } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
import { createDropwiseLifecycleValidator } from "./dropwise-lifecycle-validation.js";
import { ShakeCompletionRecordSchema } from "../../../../contracts/src/shake-completion-commit.js";
import { AddInspectionRecordSchema, AddIntakeRecordSchema, AddTargetRecordSchema, AddBatchFinishRecordSchema, AddCompletionRecordSchema, AddPostCleanCycleRecordSchema, AddPreCleanCycleRecordSchema } from "../../../../contracts/src/add-lifecycle-commit.js";
import { createAddLifecycleValidator } from "./add-lifecycle-validation.js";
import { AddLifecycleOperation } from "../../../../contracts/src/add-lifecycle-commit.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { TitrationBudgetRevisionRecordSchema } from "../../../../contracts/src/titration-budget-revision.js";
import { TaskPositionRefreshRecordSchema } from "../../../../contracts/src/task-position-refresh.js";
import { WaterBatchRecordSchema, WaterIntakeRecordSchema, WaterCompletionRecordSchema, WaterBeginPreCleanRecordSchema, WaterContinuePreCleanRecordSchema, WaterLifecycleOperation } from "../../../../contracts/src/water-lifecycle-commit.js";
import { createWaterLifecycleValidator } from "./water-lifecycle-validation.js";
import { DeviceStateRecordSchema } from "../../../../contracts/src/device-state-commit.js";
import { SimulationLiquidResetRecordSchema } from "../../../../contracts/src/simulation-liquid-reset.js";
import { RecoveryRecordSchema, SimulationEffectRecordSchema, SimulationInitializationRecordSchema, SimulationPositionEffectRecordSchema, SimulationPositionAdvanceRecordSchema, SimulationValveEffectRecordSchema, SimulationPumpEffectRecordSchema, SimulationIntakePumpRecordSchema, SimulationCleanWaitRecordSchema, SimulationCleanParallelRecordSchema, SimulationCleanCycleRecordSchema, SimulationCleanCompletionRecordSchema, SimulationTitrationSegmentRecordSchema, SimulationEffectOperation } from "../../../../contracts/src/simulation-commit.js";
import { TailQuarantineRecordSchema } from "../../../../contracts/src/tail-quarantine.js";
import { SegmentPublishedRecordSchema } from "../../../../contracts/src/segment-publication.js";
import { LocalTaskControlRecordSchema, LocalTaskProgressRecordSchema, TaskAcceptedRecordSchema } from "../../../../contracts/src/task-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";
import { deviceJournalValidators } from "./device-journal-codec.js";
import { JournalCodec, JournalEventValidator } from "./journal-codec.js";
import type { JournalEventValidators } from "./journal-codec.js";
import { createEffectOperationValidator } from "./effect-operation-validation.js";

class TaskAcceptedEventValidator extends JournalEventValidator<JournalEventType.TaskAccepted> {
  override readonly event_type = JournalEventType.TaskAccepted;
  private readonly validator = createValidator(TaskAcceptedRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class TaskControlCommittedEventValidator extends JournalEventValidator<JournalEventType.TaskControlCommitted> {
  override readonly event_type = JournalEventType.TaskControlCommitted;
  private readonly validator = createValidator(LocalTaskControlRecordSchema, true);
  override validate(input: unknown) { return this.validator(input); }
}
enum CleanCompletionRecordIssueCode { BindingMismatch = "clean_completion_event_binding_mismatch" }
enum TitrationSegmentRecordIssueCode { BindingMismatch = "titration_segment_service_instance_mismatch" }
type EffectCommittedRecord = Extract<Static<typeof SimulationBusinessRecordSchema>, { event_type: JournalEventType.EffectCommitted }>;
const effectRecordSchema = Type.Union([LocalTaskProgressRecordSchema, SimulationEffectRecordSchema]);
class EffectCommittedEventValidator extends JournalEventValidator<JournalEventType.EffectCommitted> {
  override readonly event_type = JournalEventType.EffectCommitted;
  private readonly validator = createEffectOperationValidator(effectRecordSchema, SimulationPositionEffectRecordSchema, SimulationPositionAdvanceRecordSchema, SimulationValveEffectRecordSchema, SimulationPumpEffectRecordSchema, SimulationIntakePumpRecordSchema, SimulationCleanWaitRecordSchema, SimulationCleanParallelRecordSchema, SimulationCleanCycleRecordSchema, SimulationCleanCompletionRecordSchema, SimulationTitrationSegmentRecordSchema);
  override validate(input: unknown): ValidationResult<EffectCommittedRecord> {
    const checked = this.validator(input); if (!checked.valid) return checked;
    const record = checked.value;
    if (record.payload.operation === SimulationEffectOperation.TitrationSegment && record.service_instance_id !== record.payload.request.service_instance_id) {
      return { valid: false, issues: [{ path: "/payload/request/service_instance_id", code: TitrationSegmentRecordIssueCode.BindingMismatch,
        message: "Titration segment belongs to another service instance." }] };
    }
    if (record.payload.operation === SimulationEffectOperation.CleanComplete && record.event_id !== record.payload.completion_event_id) {
      return { valid: false as const, issues: [{ path: "/payload/completion_event_id", code: CleanCompletionRecordIssueCode.BindingMismatch,
        message: "Clean completion event identity does not match its record." }] };
    }
    return checked;
  }
}
class SimulationInitializedEventValidator extends JournalEventValidator<JournalEventType.SimulationInitialized> {
  override readonly event_type = JournalEventType.SimulationInitialized;
  private readonly validator = createValidator(SimulationInitializationRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class FieldInitializedEventValidator extends JournalEventValidator<JournalEventType.FieldInitialized> {
  override readonly event_type = JournalEventType.FieldInitialized;
  private readonly validator = createValidator(FieldInitializationRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class FieldHandoverEventValidator extends JournalEventValidator<JournalEventType.FieldHandover> {
  override readonly event_type = JournalEventType.FieldHandover;
  private readonly validator = createValidator(FieldHandoverRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
enum SimulationLiquidRecordIssueCode { BindingMismatch = "simulation_liquid_binding_mismatch" }
class SimulationLiquidResetEventValidator extends JournalEventValidator<JournalEventType.SimulationLiquidReset> {
  override readonly event_type = JournalEventType.SimulationLiquidReset;
  private readonly validator = createValidator(SimulationLiquidResetRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input); if (!checked.valid) return checked;
    const record = checked.value, payload = record.payload;
    if (record.event_id !== payload.reset_event_id || record.service_instance_id !== payload.service_instance_id || record.correlation.communication_generation !== payload.communication_generation) {
      return { valid: false as const, issues: [{ path: "/payload", code: SimulationLiquidRecordIssueCode.BindingMismatch, message: "Simulation liquid declaration identity does not match its record." }] };
    }
    return checked;
  }
}
enum DeviceStateIssueCode { BindingMismatch = "device_state_binding_mismatch" }
class DeviceStateCommittedEventValidator extends JournalEventValidator<JournalEventType.DeviceStateCommitted> {
  override readonly event_type = JournalEventType.DeviceStateCommitted;
  private readonly validator = createValidator(DeviceStateRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input);
    if (!checked.valid) return checked;
    if (checked.value.service_instance_id !== checked.value.payload.service_instance_id) {
      return { valid: false as const, issues: [{ path: "/payload/service_instance_id", code: DeviceStateIssueCode.BindingMismatch,
        message: "Device state belongs to another service instance." }] };
    }
    return checked;
  }
}
class TaskPositionRefreshedEventValidator extends JournalEventValidator<JournalEventType.TaskPositionRefreshed> {
  override readonly event_type = JournalEventType.TaskPositionRefreshed;
  private readonly validator = createValidator(TaskPositionRefreshRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input);
    if (!checked.valid) return checked;
    if (checked.value.service_instance_id !== checked.value.payload.service_instance_id) {
      return { valid: false as const, issues: [{ path: "/payload/service_instance_id", code: DeviceStateIssueCode.BindingMismatch,
        message: "Task position query belongs to another service instance." }] };
    }
    return checked;
  }
}
enum ShakeCompletionRecordIssueCode { BindingMismatch = "shake_completion_binding_mismatch" }
class ShakeCompletionEventValidator extends JournalEventValidator<JournalEventType.ShakeLifecycleCommitted> {
  override readonly event_type = JournalEventType.ShakeLifecycleCommitted;
  private readonly validator = createValidator(ShakeCompletionRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input); if (!checked.valid) return checked;
    if (checked.value.event_id !== checked.value.payload.completion_event_id) return { valid: false as const,
      issues: [{ path: "/payload/completion_event_id", code: ShakeCompletionRecordIssueCode.BindingMismatch, message: "Shake completion event identity does not match its record." }] };
    return checked;
  }
}
enum WaterLifecycleRecordIssueCode { BindingMismatch = "water_completion_binding_mismatch" }
class WaterLifecycleEventValidator extends JournalEventValidator<JournalEventType.WaterLifecycleCommitted> {
  override readonly event_type = JournalEventType.WaterLifecycleCommitted;
  private readonly validator = createWaterLifecycleValidator(WaterBatchRecordSchema, WaterIntakeRecordSchema, WaterCompletionRecordSchema, WaterBeginPreCleanRecordSchema, WaterContinuePreCleanRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input); if (!checked.valid) return checked;
    const record = checked.value;
    if (record.payload.operation === WaterLifecycleOperation.Complete && record.event_id !== record.payload.completion_event_id) {
      return { valid: false as const, issues: [{ path: "/payload/completion_event_id", code: WaterLifecycleRecordIssueCode.BindingMismatch,
        message: "Water completion event identity does not match its record." }] };
    }
    return checked;
  }
}
enum AddLifecycleRecordIssueCode { BindingMismatch = "add_completion_binding_mismatch" }
class AddLifecycleEventValidator extends JournalEventValidator<JournalEventType.AddLifecycleCommitted> {
  override readonly event_type = JournalEventType.AddLifecycleCommitted;
  private readonly validator = createAddLifecycleValidator(AddInspectionRecordSchema, AddIntakeRecordSchema, AddTargetRecordSchema, AddBatchFinishRecordSchema, AddPostCleanCycleRecordSchema, AddCompletionRecordSchema, AddPreCleanCycleRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input); if (!checked.valid) return checked;
    const record = checked.value;
    if (record.payload.operation === AddLifecycleOperation.Complete && record.event_id !== record.payload.completion_event_id) {
      return { valid: false as const, issues: [{ path: "/payload/completion_event_id", code: AddLifecycleRecordIssueCode.BindingMismatch,
        message: "Add completion event identity does not match its record." }] };
    }
    return checked;
  }
}
enum DropwiseLifecycleRecordIssueCode { BindingMismatch = "dropwise_completion_binding_mismatch", DispositionIdentityMismatch = "dropwise_disposition_identity_mismatch" }
class DropwiseLifecycleEventValidator extends JournalEventValidator<JournalEventType.DropwiseLifecycleCommitted> {
  override readonly event_type = JournalEventType.DropwiseLifecycleCommitted;
  private readonly validator = createDropwiseLifecycleValidator(DropwiseInspectionRecordSchema, DropwiseIntakeRecordSchema, DropwiseTargetRecordSchema, DropwiseBatchFinishRecordSchema, DropwiseNextPortionRecordSchema, DropwisePostCleanCycleRecordSchema, DropwiseCompletionRecordSchema, DropwiseDispositionRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input); if (!checked.valid) return checked;
    const record = checked.value;
    if (record.payload.operation === DropwiseLifecycleOperation.Complete && record.event_id !== record.payload.completion_event_id) {
      return { valid: false as const, issues: [{ path: "/payload/completion_event_id", code: DropwiseLifecycleRecordIssueCode.BindingMismatch,
        message: "Dropwise completion event identity does not match its record." }] };
    }
    if (record.payload.operation === DropwiseLifecycleOperation.DisposeResidue && record.event_id !== record.payload.commit_id)
      return { valid: false as const, issues: [{ path: "/payload/commit_id", code: DropwiseLifecycleRecordIssueCode.DispositionIdentityMismatch,
        message: "Dropwise disposition event identity does not match its record." }] };
    return checked;
  }
}
class StartupLifecycleEventValidator extends JournalEventValidator<JournalEventType.StartupLifecycleCommitted> {
  override readonly event_type = JournalEventType.StartupLifecycleCommitted;
  private readonly validator = createStartupLifecycleValidator(StartupInspectionRecordSchema, StartupArmReserveRecordSchema, StartupArmSettleRecordSchema, StartupPreparationReserveRecordSchema, StartupPreparationSettleRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
enum TitrationRefillRecordIssueCode { BindingMismatch = "titration_refill_service_instance_mismatch" }
enum TitrationReviewRecordIssueCode { BindingMismatch = "titration_review_service_instance_mismatch", EventMismatch = "titration_review_resolution_event_mismatch" }
class TitrationLifecycleEventValidator extends JournalEventValidator<JournalEventType.TitrationLifecycleCommitted> {
  override readonly event_type = JournalEventType.TitrationLifecycleCommitted;
  private readonly validator = createTitrationLifecycleValidator(TitrationInspectionRecordSchema, TitrationIntakeRecordSchema, TitrationTargetRecordSchema, TitrationRefillRecordSchema, TitrationFinalReviewStartRecordSchema, TitrationFinalReviewResolutionRecordSchema, TitrationResidueRecordSchema, TitrationCompletionRecordSchema, TitrationUnknownDoseRecordSchema, TitrationVisionWindowPauseRecordSchema, TitrationDispositionRecordSchema, TitrationCleanCycleRecordSchema, TitrationVisionControlRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input); if (!checked.valid) return checked;
    const record = checked.value;
    if (record.payload.operation === TitrationLifecycleOperation.PrepareRefill
      && (record.service_instance_id !== record.payload.request.service_instance_id || record.service_instance_id !== record.payload.binding.service_instance_id)) {
      return { valid: false as const, issues: [{ path: "/payload", code: TitrationRefillRecordIssueCode.BindingMismatch,
        message: "Titration refill request or binding belongs to another service instance." }] };
    }
    if (record.payload.operation === TitrationLifecycleOperation.BeginFinalReview || record.payload.operation === TitrationLifecycleOperation.ResolveFinalReview
      || record.payload.operation === TitrationLifecycleOperation.RecordVisionControl) {
      if (record.service_instance_id !== record.payload.binding.service_instance_id) {
        return { valid: false as const, issues: [{ path: "/payload/binding", code: TitrationReviewRecordIssueCode.BindingMismatch,
          message: "Vision control or final review binding belongs to another service instance." }] };
      }
    }
    if ((record.payload.operation === TitrationLifecycleOperation.ResolveFinalReview || record.payload.operation === TitrationLifecycleOperation.RecordVisionControl
      || record.payload.operation === TitrationLifecycleOperation.Complete)
      && record.event_id !== record.payload.commit_id) {
      return { valid: false as const, issues: [{ path: "/event_id", code: TitrationReviewRecordIssueCode.EventMismatch,
        message: "Titration completion, vision control and review resolution must use their commit ID as the journal event ID." }] };
    }
    return checked;
  }
}
enum RecoveryRecordIssueCode { BindingMismatch = "recovery_binding_mismatch" }
class RecoveryCommittedEventValidator extends JournalEventValidator<JournalEventType.RecoveryCommitted> {
  override readonly event_type = JournalEventType.RecoveryCommitted;
  private readonly validator = createValidator(RecoveryRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input);
    if (!checked.valid) return checked;
    const record = checked.value, payload = record.payload;
    if (record.event_id !== payload.recovery_event_id || record.record_seq !== payload.previous_boundary.record_seq + 1) {
      return { valid: false as const, issues: [{ path: "/payload", code: RecoveryRecordIssueCode.BindingMismatch,
        message: "Recovery event identity or predecessor does not match its record." }] };
    }
    return checked;
  }
}
enum TailQuarantineRecordIssueCode { BindingMismatch = "tail_isolation_binding_mismatch" }
class TailIsolatedEventValidator extends JournalEventValidator<JournalEventType.TailIsolated> {
  override readonly event_type = JournalEventType.TailIsolated;
  private readonly validator = createValidator(TailQuarantineRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input);
    if (!checked.valid) return checked;
    const record = checked.value, previous = record.payload.previous_boundary;
    if (record.record_seq !== previous.record_seq + 1) {
      return { valid: false as const, issues: [{ path: "/payload/previous_boundary", code: TailQuarantineRecordIssueCode.BindingMismatch,
        message: "Tail isolation predecessor does not match its record." }] };
    }
    return checked;
  }
}
enum BudgetRevisionRecordIssue { ResumeIdentityMismatch = "budget_resume_identity_mismatch" }
class BudgetRevisionEventValidator extends JournalEventValidator<JournalEventType.BudgetRevisionCommitted> {
  override readonly event_type = JournalEventType.BudgetRevisionCommitted;
  private readonly validator = createValidator(TitrationBudgetRevisionRecordSchema);
  override validate(input: unknown) {
    const checked = this.validator(input);
    if (!checked.valid) return checked;
    const { payload, service_instance_id, event_id } = checked.value;
    if (payload.resume && (payload.resume.ready.binding.service_instance_id !== service_instance_id || event_id !== payload.commit_id)) {
      return { valid: false as const, issues: [{ path: "/payload/resume", code: BudgetRevisionRecordIssue.ResumeIdentityMismatch,
        message: "Budget revision resume binding or event identity differs from the record header." }] };
    }
    return checked;
  }
}
class CalibrationEvidenceValidator extends JournalEventValidator<JournalEventType.CalibrationReviewed> {
  override readonly event_type = JournalEventType.CalibrationReviewed;
  override readonly validate = createValidator(CalibrationEvidenceRecordSchema);
}
class LabExportValidator extends JournalEventValidator<JournalEventType.LabDataExported> {
  override readonly event_type = JournalEventType.LabDataExported;
  private readonly validator = createValidator(LabExportRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class VisionArtifactValidator extends JournalEventValidator<JournalEventType.VisionArtifactCommitted> {
  override readonly event_type = JournalEventType.VisionArtifactCommitted;
  override readonly validate = createValidator(VisionArtifactRecordSchema);
}
class VisionResultValidator extends JournalEventValidator<JournalEventType.VisionResultCommitted> {
  override readonly event_type = JournalEventType.VisionResultCommitted;
  override readonly validate = createValidator(VisionResultRecordSchema);
}
class LabPartValidator extends JournalEventValidator<JournalEventType.LabDataPart> {
  override readonly event_type = JournalEventType.LabDataPart;
  override readonly validate = createValidator(LabPartRecordSchema);
}
class LabSealValidator extends JournalEventValidator<JournalEventType.LabDataSealed> {
  override readonly event_type = JournalEventType.LabDataSealed;
  override readonly validate = createValidator(LabSealRecordSchema);
}
class LabCommitValidator extends JournalEventValidator<JournalEventType.LabDataCommitted> {
  override readonly event_type = JournalEventType.LabDataCommitted;
  private readonly validator = createValidator(LabCommitRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class ReconciliationEventValidator extends JournalEventValidator<JournalEventType.ReconciliationCommitted> {
  override readonly event_type = JournalEventType.ReconciliationCommitted;
  private readonly validator = createValidator(ReconciliationSubmitRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class SegmentPublishedEventValidator extends JournalEventValidator<JournalEventType.SegmentPublished> {
  override readonly event_type = JournalEventType.SegmentPublished;
  private readonly validator = createValidator(SegmentPublishedRecordSchema);
  override validate(input: unknown) { return this.validator(input); }
}
type SimulationJournalEvent = JournalEventType.CalibrationReviewed | JournalEventType.VisionArtifactCommitted | JournalEventType.VisionResultCommitted | JournalEventType.LabDataPart | JournalEventType.LabDataSealed | JournalEventType.LabDataExported | JournalEventType.LabDataCommitted | JournalEventType.HeartbeatWindow | JournalEventType.HeartbeatFailure | JournalEventType.SegmentPublished | JournalEventType.ReconciliationCommitted | JournalEventType.VisionProjectCommitted | JournalEventType.BudgetRevisionCommitted | JournalEventType.VisionContextCommitted | JournalEventType.VisionReadyObserved | JournalEventType.TailIsolated | JournalEventType.SendIntent | JournalEventType.ProtocolRegistered | JournalEventType.DeviceObservation
  | JournalEventType.TaskAccepted | JournalEventType.TaskControlCommitted | JournalEventType.EffectCommitted | JournalEventType.FieldHandover | JournalEventType.FieldInitialized | JournalEventType.SimulationInitialized | JournalEventType.RecoveryCommitted | JournalEventType.DeviceStateCommitted | JournalEventType.TaskPositionRefreshed | JournalEventType.WaterLifecycleCommitted | JournalEventType.ShakeLifecycleCommitted | JournalEventType.AddLifecycleCommitted | JournalEventType.DropwiseLifecycleCommitted | JournalEventType.TitrationLifecycleCommitted | JournalEventType.StartupLifecycleCommitted | JournalEventType.SimulationLiquidReset;
export function createSimulationJournalCodec(): JournalCodec {
  const validators: JournalEventValidators<SimulationJournalEvent> = Object.freeze({
    ...deviceJournalValidators,
    [JournalEventType.VisionArtifactCommitted]: new VisionArtifactValidator(),
    [JournalEventType.VisionResultCommitted]: new VisionResultValidator(),
    [JournalEventType.VisionReadyObserved]: new VisionReadyEventValidator(),
    [JournalEventType.CalibrationReviewed]: new CalibrationEvidenceValidator(),
    [JournalEventType.LabDataExported]: new LabExportValidator(),
    [JournalEventType.LabDataPart]: new LabPartValidator(),
    [JournalEventType.LabDataSealed]: new LabSealValidator(),
    [JournalEventType.LabDataCommitted]: new LabCommitValidator(),
    [JournalEventType.VisionProjectCommitted]: new VisionProjectEventValidator(),
    [JournalEventType.ReconciliationCommitted]: new ReconciliationEventValidator(),
    [JournalEventType.VisionContextCommitted]: new VisionWindowEventValidator(),
    [JournalEventType.BudgetRevisionCommitted]: new BudgetRevisionEventValidator(),
    [JournalEventType.TaskAccepted]: new TaskAcceptedEventValidator(),
    [JournalEventType.TaskControlCommitted]: new TaskControlCommittedEventValidator(),
    [JournalEventType.EffectCommitted]: new EffectCommittedEventValidator(),
    [JournalEventType.SimulationInitialized]: new SimulationInitializedEventValidator(),
    [JournalEventType.FieldInitialized]: new FieldInitializedEventValidator(),
    [JournalEventType.FieldHandover]: new FieldHandoverEventValidator(),
    [JournalEventType.SimulationLiquidReset]: new SimulationLiquidResetEventValidator(),
    [JournalEventType.RecoveryCommitted]: new RecoveryCommittedEventValidator(),
    [JournalEventType.DeviceStateCommitted]: new DeviceStateCommittedEventValidator(),
    [JournalEventType.TaskPositionRefreshed]: new TaskPositionRefreshedEventValidator(),
    [JournalEventType.WaterLifecycleCommitted]: new WaterLifecycleEventValidator(),
    [JournalEventType.ShakeLifecycleCommitted]: new ShakeCompletionEventValidator(),
    [JournalEventType.AddLifecycleCommitted]: new AddLifecycleEventValidator(),
    [JournalEventType.DropwiseLifecycleCommitted]: new DropwiseLifecycleEventValidator(),
    [JournalEventType.StartupLifecycleCommitted]: new StartupLifecycleEventValidator(),
    [JournalEventType.TitrationLifecycleCommitted]: new TitrationLifecycleEventValidator(),
    [JournalEventType.TailIsolated]: new TailIsolatedEventValidator(),
    [JournalEventType.SegmentPublished]: new SegmentPublishedEventValidator(),
  });
  return new JournalCodec(new Map(Object.entries(validators)));
}
