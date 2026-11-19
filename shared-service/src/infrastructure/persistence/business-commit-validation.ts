import { Type } from "@sinclair/typebox";
import { VisionWindowCommitSchema } from "../../../../contracts/src/vision-window-commit.js";
import { TitrationBudgetRevisionCommitSchema } from "../../../../contracts/src/titration-budget-revision.js";
import { TitrationInspectionCommitSchema, TitrationIntakeCommitSchema, TitrationTargetCommitSchema, TitrationRefillCommitSchema, TitrationFinalReviewStartCommitSchema, TitrationFinalReviewResolutionCommitSchema, TitrationResidueCommitSchema, TitrationCompletionCommitSchema, TitrationUnknownDoseCommitSchema, TitrationVisionWindowPauseCommitSchema } from "../../../../contracts/src/titration-lifecycle-commit.js";
import { createTitrationLifecycleValidator } from "./titration-lifecycle-validation.js";
import { StartupInspectionCommitSchema, StartupArmReserveCommitSchema, StartupArmSettleCommitSchema } from "../../../../contracts/src/startup-lifecycle-commit.js";
import { createStartupLifecycleValidator } from "./startup-lifecycle-validation.js";
import { DropwiseInspectionCommitSchema, DropwiseIntakeCommitSchema, DropwiseTargetCommitSchema, DropwiseBatchFinishCommitSchema, DropwiseNextPortionCommitSchema, DropwisePostCleanCycleCommitSchema, DropwiseCompletionCommitSchema } from "../../../../contracts/src/dropwise-lifecycle-commit.js";
import { createDropwiseLifecycleValidator } from "./dropwise-lifecycle-validation.js";
import { ShakeCompletionCommitSchema } from "../../../../contracts/src/shake-completion-commit.js";
import { AddInspectionCommitSchema, AddIntakeCommitSchema, AddTargetCommitSchema, AddBatchFinishCommitSchema, AddCompletionCommitSchema, AddPostCleanCycleCommitSchema, AddPreCleanCycleCommitSchema } from "../../../../contracts/src/add-lifecycle-commit.js";
import { createAddLifecycleValidator } from "./add-lifecycle-validation.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { TaskPositionRefreshDraftSchema } from "../../../../contracts/src/task-position-refresh.js";
import { WaterBatchCommitSchema, WaterIntakeCommitSchema, WaterCompletionCommitSchema } from "../../../../contracts/src/water-lifecycle-commit.js";
import { createWaterLifecycleValidator } from "./water-lifecycle-validation.js";
import { DeviceStateCommitSchema } from "../../../../contracts/src/device-state-commit.js";
import { SimulationLiquidResetDraftSchema } from "../../../../contracts/src/simulation-liquid-reset.js";
import { RecoveryCommitSchema, SimulationEffectDraftSchema, SimulationInitializationDraftSchema, SimulationPositionEffectDraftSchema, SimulationPositionAdvanceDraftSchema, SimulationValveEffectDraftSchema, SimulationPumpEffectDraftSchema, SimulationIntakePumpDraftSchema, SimulationCleanWaitDraftSchema, SimulationCleanParallelDraftSchema, SimulationCleanCycleDraftSchema, SimulationCleanCompletionDraftSchema, SimulationTitrationSegmentDraftSchema } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationBusinessCommit } from "../../../../contracts/src/simulation-commit.js";
import { LocalTaskControlDraftSchema, LocalTaskProgressDraftSchema, TaskAcceptedDraftSchema } from "../../../../contracts/src/task-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";
import { createEffectOperationValidator } from "./effect-operation-validation.js";

type CommitEvent = SimulationBusinessCommit["event_type"];
abstract class CommitValidator<E extends CommitEvent = CommitEvent> {
  abstract readonly event_type: E;
  abstract validate(input: unknown): ValidationResult<Extract<SimulationBusinessCommit, { event_type: E }>>;
}
class AcceptedValidator extends CommitValidator<JournalEventType.TaskAccepted> {
  override readonly event_type = JournalEventType.TaskAccepted;
  private readonly validator = createValidator(TaskAcceptedDraftSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class ControlValidator extends CommitValidator<JournalEventType.TaskControlCommitted> {
  override readonly event_type = JournalEventType.TaskControlCommitted;
  private readonly validator = createValidator(LocalTaskControlDraftSchema, true);
  override validate(input: unknown) { return this.validator(input); }
}
class ProgressValidator extends CommitValidator<JournalEventType.EffectCommitted> {
  override readonly event_type = JournalEventType.EffectCommitted;
  private readonly validator = createValidator(LocalTaskProgressDraftSchema);
  override validate(input: unknown) { return this.validator(input); }
}
const effectSchema = Type.Union([LocalTaskProgressDraftSchema, SimulationEffectDraftSchema]);
class SimulationEffectValidator extends CommitValidator<JournalEventType.EffectCommitted> {
  override readonly event_type = JournalEventType.EffectCommitted;
  private readonly validator = createEffectOperationValidator(effectSchema, SimulationPositionEffectDraftSchema, SimulationPositionAdvanceDraftSchema, SimulationValveEffectDraftSchema, SimulationPumpEffectDraftSchema, SimulationIntakePumpDraftSchema, SimulationCleanWaitDraftSchema, SimulationCleanParallelDraftSchema, SimulationCleanCycleDraftSchema, SimulationCleanCompletionDraftSchema, SimulationTitrationSegmentDraftSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class InitializationValidator extends CommitValidator<JournalEventType.SimulationInitialized> {
  override readonly event_type = JournalEventType.SimulationInitialized;
  private readonly validator = createValidator(SimulationInitializationDraftSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class RecoveryValidator extends CommitValidator<JournalEventType.RecoveryCommitted> {
  override readonly event_type = JournalEventType.RecoveryCommitted;
  private readonly validator = createValidator(RecoveryCommitSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class DeviceStateValidator extends CommitValidator<JournalEventType.DeviceStateCommitted> {
  override readonly event_type = JournalEventType.DeviceStateCommitted;
  private readonly validator = createValidator(DeviceStateCommitSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class TaskPositionRefreshValidator extends CommitValidator<JournalEventType.TaskPositionRefreshed> {
  override readonly event_type = JournalEventType.TaskPositionRefreshed;
  private readonly validator = createValidator(TaskPositionRefreshDraftSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class ShakeCompletionValidator extends CommitValidator<JournalEventType.ShakeLifecycleCommitted> {
  override readonly event_type = JournalEventType.ShakeLifecycleCommitted;
  private readonly validator = createValidator(ShakeCompletionCommitSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class WaterLifecycleValidator extends CommitValidator<JournalEventType.WaterLifecycleCommitted> {
  override readonly event_type = JournalEventType.WaterLifecycleCommitted;
  private readonly validator = createWaterLifecycleValidator(WaterBatchCommitSchema, WaterIntakeCommitSchema, WaterCompletionCommitSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class AddLifecycleValidator extends CommitValidator<JournalEventType.AddLifecycleCommitted> {
  override readonly event_type = JournalEventType.AddLifecycleCommitted;
  private readonly validator = createAddLifecycleValidator(AddInspectionCommitSchema, AddIntakeCommitSchema, AddTargetCommitSchema, AddBatchFinishCommitSchema, AddPostCleanCycleCommitSchema, AddCompletionCommitSchema, AddPreCleanCycleCommitSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class DropwiseLifecycleValidator extends CommitValidator<JournalEventType.DropwiseLifecycleCommitted> {
  override readonly event_type = JournalEventType.DropwiseLifecycleCommitted;
  private readonly validator = createDropwiseLifecycleValidator(DropwiseInspectionCommitSchema, DropwiseIntakeCommitSchema, DropwiseTargetCommitSchema, DropwiseBatchFinishCommitSchema, DropwiseNextPortionCommitSchema, DropwisePostCleanCycleCommitSchema, DropwiseCompletionCommitSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class SimulationLiquidResetValidator extends CommitValidator<JournalEventType.SimulationLiquidReset> {
  override readonly event_type = JournalEventType.SimulationLiquidReset;
  private readonly validator = createValidator(SimulationLiquidResetDraftSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class StartupLifecycleValidator extends CommitValidator<JournalEventType.StartupLifecycleCommitted> {
  override readonly event_type = JournalEventType.StartupLifecycleCommitted;
  private readonly validator = createStartupLifecycleValidator(StartupInspectionCommitSchema, StartupArmReserveCommitSchema, StartupArmSettleCommitSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class TitrationLifecycleValidator extends CommitValidator<JournalEventType.TitrationLifecycleCommitted> {
  override readonly event_type = JournalEventType.TitrationLifecycleCommitted;
  private readonly validator = createTitrationLifecycleValidator(TitrationInspectionCommitSchema, TitrationIntakeCommitSchema, TitrationTargetCommitSchema, TitrationRefillCommitSchema, TitrationFinalReviewStartCommitSchema, TitrationFinalReviewResolutionCommitSchema, TitrationResidueCommitSchema, TitrationCompletionCommitSchema, TitrationUnknownDoseCommitSchema, TitrationVisionWindowPauseCommitSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class BudgetRevisionValidator extends CommitValidator<JournalEventType.BudgetRevisionCommitted> {
  override readonly event_type = JournalEventType.BudgetRevisionCommitted;
  private readonly validator = createValidator(TitrationBudgetRevisionCommitSchema);
  override validate(input: unknown) { return this.validator(input); }
}
class VisionWindowValidator extends CommitValidator<JournalEventType.VisionContextCommitted> {
  override readonly event_type = JournalEventType.VisionContextCommitted;
  private readonly validator = createValidator(VisionWindowCommitSchema);
  override validate(input: unknown) { return this.validator(input); }
}
type ValidatorTable<E extends CommitEvent> = { readonly [K in E]: CommitValidator<K> };
type LocalEvent = JournalEventType.TaskAccepted | JournalEventType.TaskControlCommitted | JournalEventType.EffectCommitted;
const local = Object.freeze({
  [JournalEventType.TaskAccepted]: new AcceptedValidator(),
  [JournalEventType.TaskControlCommitted]: new ControlValidator(),
  [JournalEventType.EffectCommitted]: new ProgressValidator(),
} satisfies ValidatorTable<LocalEvent>);
const simulation = Object.freeze({ ...local,
  [JournalEventType.VisionContextCommitted]: new VisionWindowValidator(),
  [JournalEventType.BudgetRevisionCommitted]: new BudgetRevisionValidator(),
  [JournalEventType.EffectCommitted]: new SimulationEffectValidator(),
  [JournalEventType.SimulationInitialized]: new InitializationValidator(),
  [JournalEventType.SimulationLiquidReset]: new SimulationLiquidResetValidator(),
  [JournalEventType.RecoveryCommitted]: new RecoveryValidator(),
  [JournalEventType.DeviceStateCommitted]: new DeviceStateValidator(),
  [JournalEventType.TaskPositionRefreshed]: new TaskPositionRefreshValidator(),
  [JournalEventType.WaterLifecycleCommitted]: new WaterLifecycleValidator(),
  [JournalEventType.ShakeLifecycleCommitted]: new ShakeCompletionValidator(),
  [JournalEventType.AddLifecycleCommitted]: new AddLifecycleValidator(),
  [JournalEventType.DropwiseLifecycleCommitted]: new DropwiseLifecycleValidator(),
  [JournalEventType.StartupLifecycleCommitted]: new StartupLifecycleValidator(),
  [JournalEventType.TitrationLifecycleCommitted]: new TitrationLifecycleValidator(),
} satisfies ValidatorTable<CommitEvent>);
const localValidators: ReadonlyMap<string, CommitValidator> = new Map(Object.entries(local));
const simulationValidators: ReadonlyMap<string, CommitValidator> = new Map(Object.entries(simulation));
enum CommitIssueCode { UnsupportedEvent = "unsupported_business_event" }
export function validateBusinessCommit(input: unknown, simulated: boolean): ValidationResult<SimulationBusinessCommit> {
  const unsupported = { valid: false as const, issues: [{ path: "/event_type", code: CommitIssueCode.UnsupportedEvent, message: "Unsupported business commit event." }] };
  if (input === null || typeof input !== "object" || !("event_type" in input) || typeof input.event_type !== "string") return unsupported;
  const validator = (simulated ? simulationValidators : localValidators).get(input.event_type);
  return validator ? validator.validate(input) : unsupported;
}
