import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { Sha256, Uuid, UnixMilliseconds } from "../../../../../contracts/src/common.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import { AxisDirection } from "../../../../../contracts/src/simulation-snapshot.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { TitrationSegmentRequestSchema } from "../../../../../contracts/src/titration-segment.js";
import type { TitrationSegmentIdentity, TitrationSegmentRequest } from "../../../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { VisionWindowDraftSchema } from "../../../../../contracts/src/vision-window-commit.js";
import type { SavedVisionWindow } from "../../../../../contracts/src/vision-window-commit.js";
import { findUnique, immutableCopy, sameValue } from "../../../domain/collections.js";
import { executableAllowance, remainingBudgetSteps } from "../../../domain/dose-allowance.js";
import type { ExecutableDoseLimit } from "../../../domain/dose-allowance.js";
import { adjustVolumeNl, nominalVolumeNl, NumericError, quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import { PumpContextError } from "../../actions/pump-context-support.js";
import { fixedTitrationProject, TitrationInspectionError } from "../../actions/titration-inspection-context.js";
import { atDispenseTarget, syringeDispenseCommand } from "../../actions/syringe-dispense-command.js";
import type { TitrationVisionInput } from "../../actions/titration-vision-context.js";
import { intakeDependencyVersions } from "../../actions/water-transfer-dependencies.js";

export enum TitrationSegmentErrorCode { InvalidInput = "invalid_input", InvalidState = "invalid_state", PreconditionFailed = "precondition_failed", BudgetExceeded = "budget_exceeded", RefillRequired = "refill_required" }
export class TitrationSegmentError extends Error {
  readonly max_available_volume_ml: number | null;
  readonly suggested_volume_ml: number | null;
  constructor(readonly code: TitrationSegmentErrorCode, allowance?: ExecutableDoseLimit) {
    super(code); this.name = "TitrationSegmentError";
    this.max_available_volume_ml = allowance ? Number(allowance.nominal_volume_nl.numerator) / Number(allowance.nominal_volume_nl.denominator) / 1e6 : null;
    this.suggested_volume_ml = allowance?.suggested_volume_nl === null || allowance === undefined ? null : Number(allowance.suggested_volume_nl) / 1e6;
  }
}
export type TitrationSegmentRequestInput = Pick<TitrationVisionInput, "task" | "device"> & Readonly<{ window: SavedVisionWindow; request: TitrationSegmentRequest; now_ms: number }>;
export type TitrationSegmentInput = TitrationSegmentRequestInput & Readonly<{ execution_identity: TitrationSegmentIdentity }>;
const validRequest = createValidator(TitrationSegmentRequestSchema);
const validWindow = createValidator(VisionWindowDraftSchema), validDevice = createValidator(SimulationDeviceEntitySchema);
const validId = createValidator(Uuid), validHash = createValidator(Sha256), validTime = createValidator(UnixMilliseconds);
function check(condition: boolean, code = TitrationSegmentErrorCode.InvalidState): asserts condition { if (!condition) throw new TitrationSegmentError(code); }
function validInput(input: TitrationSegmentRequestInput): void {
  const receipt = input.window.receipt;
  check(validRequest(input.request).valid && validTime(input.now_ms).valid
    && validWindow(input.window.commit).valid && validId(receipt.event_id).valid && validId(receipt.segment_id).valid && validHash(receipt.record_hash).valid
    && [receipt.record_seq, receipt.storage_epoch].every(value => Number.isSafeInteger(value) && value > 0), TitrationSegmentErrorCode.InvalidInput);
}
function stateFor(input: TitrationSegmentRequestInput, definition: ValidatedTaskDefinition) {
  const value = input.task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
  check(value.status === TaskStatus.Running && value.started_at !== null && value.finished_at === null && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Titrate && actionProgress?.action === ActionType.Titrate && !actionProgress.completed && actionProgress.stage === TitrationStage.Vision);
  check(actionProgress.pending_unit_id === null && actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index]);
  check([actionProgress.active_segment, actionProgress.refill_request, actionProgress.refill_stage, actionProgress.final_review, actionProgress.endpoint, actionProgress.clean_progress].every(value => value === null));
  const transfer = actionProgress.transfer_progress;
  check(transfer !== null && transfer.stage === TransferStage.Done && transfer.pending_unit_id === null && transfer.direction === TransferDirection.Dispense);
  return { actionProgress, transfer, action };
}
function windowMatches(input: TitrationSegmentRequestInput): void {
  const { window, task, device } = input, binding = window.commit.payload.binding;
  check(matchesPublishedEntity(task, window.commit.changes[0].replacement) && window.commit.changes[0].expected_version === task.version - 1);
  check(binding.task_version === task.value.task_version - 1 && binding.progress_seq === task.value.progress_seq - 1 && binding.device_version === device.version);
  check(window.commit.correlation.task_id === binding.task_id && window.commit.correlation.action_id === binding.action_id
    && window.commit.correlation.vision_session_id === binding.vision_session_id);
}
function scopeMatches(input: TitrationSegmentRequestInput, { actionProgress, transfer, action }: ReturnType<typeof stateFor>, definition: ValidatedTaskDefinition): void {
  const { request, window } = input, binding = window.commit.payload.binding;
  check(request.service_instance_id === binding.service_instance_id && request.task_id === binding.task_id && request.action_id === binding.action_id
    && request.vision_session_id === binding.vision_session_id && request.plan_revision === binding.plan_revision && request.dose_epoch === window.commit.payload.dose_epoch);
  check(binding.task_id === input.task.entity_id && binding.device_id === input.device.entity_id && binding.action_id === actionProgress.action_id
    && binding.action_index === actionProgress.action_index && binding.vision_session_id === actionProgress.vision_session_id && binding.plan_revision === input.task.value.plan_revision);
  check(actionProgress.plan_revision === input.task.value.plan_revision && actionProgress.dose_epoch === request.dose_epoch
    && transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === action.target_tube && binding.target_tube === action.target_tube);
  const project = fixedTitrationProject(definition, action);
  check(binding.vision_project_id === project.vision_project_id && binding.vision_project_version === project.vision_project_version && binding.project_hash === project.content_hash);
}
function budgetFor(input: TitrationSegmentRequestInput, definition: ValidatedTaskDefinition, actionProgress: ActiveTitrationProgress) {
  const calibration = definition.snapshot.calibrations.SYRINGE, budgets = input.task.value.budgets;
  const budget = findUnique(budgets, value => value.action_id === actionProgress.action_id && value.action_index === actionProgress.action_index);
  check(budget !== undefined && budget.budget_nl === actionProgress.budget_nl && budget.used_steps === actionProgress.used_steps && budget.reserved_steps === actionProgress.reserved_steps);
  check(budget.reserved_steps === "0" && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version
    && budgets.every(value => value.reserved_steps === "0"));
  return { budget, index: budgets.indexOf(budget) };
}
function sourceMatches(input: TitrationSegmentRequestInput, definition: ValidatedTaskDefinition, state: ReturnType<typeof stateFor>): void {
  const source = findUnique(definition.snapshot.sources, value => value.kind === SourceContainerKind.Grid && value.active
    && value.grid.x === state.action.source.x && value.grid.y === state.action.source.y), calibration = definition.snapshot.calibrations.SYRINGE;
  check(source !== undefined && source.source_id === state.transfer.source_id && source.batch_id === state.transfer.batch_id);
  check(state.transfer.calibration_id === calibration.calibration_id && state.transfer.calibration_version === calibration.version
    && state.transfer.selected_steps === "0" && state.transfer.confirmed_steps === "0");
  const captured = state.actionProgress.dependency_versions.sources;
  check(captured.length <= 1 && captured.every(value => value.source_id === source.source_id && value.batch_id === source.batch_id
    && value.source_version === source.version && value.inventory_id === source.source_id));
  check(sameValue(state.actionProgress.dependency_versions, intakeDependencyVersions(input.device, captured)), TitrationSegmentErrorCode.PreconditionFailed);
}
function requestedSteps(input: TitrationSegmentRequestInput, definition: ValidatedTaskDefinition): bigint {
  try { const requested = volumeMlToNl(input.request.volume_ml); check(requested <= BigInt(definition.snapshot.actions.syringe_capacity_nl), TitrationSegmentErrorCode.PreconditionFailed);
    return quantizeVolumeNl(requested, definition.snapshot.calibrations.SYRINGE);
  } catch (error) { if (error instanceof NumericError) throw new TitrationSegmentError(TitrationSegmentErrorCode.InvalidInput); throw error; }
}
export function titrationSegmentAllowance(input: Pick<TitrationSegmentInput, "device">, definition: ValidatedTaskDefinition, actionProgress: ActiveTitrationProgress): ExecutableDoseLimit {
  const calibration = definition.snapshot.calibrations.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE, position = input.device.value.resources.SYRINGE.position;
  check(position.knowledge === StateCertainty.Known, TitrationSegmentErrorCode.PreconditionFailed);
  const budget = remainingBudgetSteps(BigInt(actionProgress.budget_nl), BigInt(actionProgress.used_steps), 0n, calibration);
  const travel = BigInt(profile.direction === AxisDirection.Positive ? position.value - profile.min_position : profile.max_position - position.value);
  const limit = [budget, travel, BigInt(profile.max_delta), quantizeVolumeNl(BigInt(definition.snapshot.actions.syringe_capacity_nl), calibration)].reduce((left, right) => left < right ? left : right);
  check(limit >= 0n); return immutableCopy(executableAllowance(limit, calibration));
}
function commandFor(input: TitrationSegmentRequestInput, definition: ValidatedTaskDefinition, state: ReturnType<typeof stateFor>, steps: bigint) {
  try {
    check(atDispenseTarget(input.device, definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: state.action.target_tube })), TitrationSegmentErrorCode.PreconditionFailed);
    return syringeDispenseCommand(definition, input.device, steps);
  } catch (error) { if (error instanceof PumpContextError || error instanceof TransferLocationError) throw new TitrationSegmentError(TitrationSegmentErrorCode.PreconditionFailed); throw error; }
}
export class TitrationSegmentRequestContext {
  private constructor(readonly input: TitrationSegmentRequestInput, readonly definition: ValidatedTaskDefinition, private readonly state: ReturnType<typeof stateFor>,
    readonly budget_index: number, readonly steps: bigint, readonly remaining: ReturnType<typeof adjustVolumeNl>,
    readonly path: Extract<TitrationSegmentInput["device"]["value"]["liquid_path"], { knowledge: StateCertainty.Known }>) { Object.freeze(this); }
  get task() { return this.input.task; }
  get device() { return this.input.device; }
  get progress() { return this.state.actionProgress; }
  get action() { return this.state.action; }
  static create(input: TitrationSegmentRequestInput): TitrationSegmentRequestContext {
    validInput(input); const captured = ValidatedTaskDefinition.capture(input.task);
    check(captured !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const { task, definition } = captured;
    const copied = Object.freeze({ task, ...immutableCopy({ device: input.device, window: input.window, request: input.request, now_ms: input.now_ms }) });
    const state = stateFor(copied, definition);
    windowMatches(copied); check(copied.now_ms >= Date.parse(copied.task.value.updated_at));
    try { scopeMatches(copied, state, definition); } catch (error) { if (error instanceof TitrationInspectionError) throw new TitrationSegmentError(TitrationSegmentErrorCode.InvalidState); throw error; }
    const budget = budgetFor(copied, definition, state.actionProgress); sourceMatches(copied, definition, state);
    const steps = requestedSteps(copied, definition);
    if (steps > remainingBudgetSteps(BigInt(state.actionProgress.budget_nl), BigInt(state.actionProgress.used_steps), 0n, definition.snapshot.calibrations.SYRINGE))
      throw new TitrationSegmentError(TitrationSegmentErrorCode.BudgetExceeded, titrationSegmentAllowance(copied, definition, state.actionProgress));
    const path = copied.device.value.liquid_path;
    check(path.knowledge === StateCertainty.Known && path.syringe_contents.value.source_id === state.transfer.source_id
      && path.syringe_contents.value.batch_id === state.transfer.batch_id, TitrationSegmentErrorCode.PreconditionFailed);
    const contents = path.syringe_contents.value.volume_nl;
    check(BigInt(contents.numerator) <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(contents.denominator), TitrationSegmentErrorCode.PreconditionFailed);
    const remaining = adjustVolumeNl(contents, nominalVolumeNl(steps, definition.snapshot.calibrations.SYRINGE), -1);
    return new TitrationSegmentRequestContext(copied, definition, Object.freeze(state), budget.index, steps, remaining === null ? null : immutableCopy(remaining), path);
  }
  dispenseCommand() {
    check(this.remaining !== null, TitrationSegmentErrorCode.RefillRequired);
    return commandFor(this.input, this.definition, this.state, this.steps);
  }
}
export class TitrationSegmentContext {
  private constructor(readonly input: TitrationSegmentInput, readonly definition: ValidatedTaskDefinition, readonly progress: ActiveTitrationProgress,
    readonly budget_index: number, readonly steps: bigint, readonly command: ReturnType<typeof syringeDispenseCommand>,
    readonly remaining: NonNullable<ReturnType<typeof adjustVolumeNl>>, readonly path: TitrationSegmentRequestContext["path"]) { Object.freeze(this); }
  get task() { return this.input.task; }
  get device() { return this.input.device; }
  static create(input: TitrationSegmentInput): TitrationSegmentContext {
    check(validId(input.execution_identity.unit_id).valid && validId(input.execution_identity.operation_id).valid, TitrationSegmentErrorCode.InvalidInput);
    const context = TitrationSegmentRequestContext.create(input);
    if (context.remaining === null) throw new TitrationSegmentError(TitrationSegmentErrorCode.RefillRequired);
    return new TitrationSegmentContext(Object.freeze({ ...context.input, execution_identity: immutableCopy(input.execution_identity) }), context.definition, context.progress, context.budget_index, context.steps,
      context.dispenseCommand(), context.remaining, context.path);
  }
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.progress.dependency_versions.sources); }
}
