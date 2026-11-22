import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import type { PauseDecision } from "../../../../../contracts/src/action-decision.js";
import { UvProgressSchema, UvStage } from "../../../../../contracts/src/action-progress.js";
import type { UvProgress } from "../../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { DeviceObservationSchema } from "../../../../../contracts/src/device-observation.js";
import { CommunicationState, Effect, MotionMode, ReferenceKind, TerminalCode } from "../../../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../../../contracts/src/device-results.js";
import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { ActionOf } from "../../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { TaskPause } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { immutableActionContext, terminalActionFacts, type ActionContext, type SavedTerminalActionFact } from "../core/index.js";

export enum UvActionErrorCode { InvalidProgress = "INVALID_PROGRESS", InvalidFact = "INVALID_FACT" }
export class UvActionError extends Error {
  constructor(readonly code: UvActionErrorCode) { super(code); this.name = "UvActionError"; }
}
function check(condition: boolean, code = UvActionErrorCode.InvalidProgress): asserts condition {
  if (!condition) throw new UvActionError(code);
}
const validId = createValidator(Uuid), validProgress = createValidator(UvProgressSchema);
const validInventory = createValidator(SimulationInventoryEntitySchema), validDevice = createValidator(SimulationDeviceEntitySchema);
const validObservation = createValidator(DeviceObservationSchema);
export function pauseUv(progress: UvProgress, pause_id: string, reason: Exclude<TaskPause["reason"], PauseReason.BudgetExhausted>, locked = false): PauseDecision {
  const required_items: TaskPause["required_items"] = reason === PauseReason.DeviceNotReady ? [{ kind: TaskRequirementKind.DeviceReady }] : [];
  const fields = { pause_id, action_id: progress.action_id, reason, reconciliation_id: null, required_items };
  const value: TaskPause = locked
    ? { ...fields, locked: true, allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] }
    : { ...fields, locked: false, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] };
  return { schema_version: 1, kind: ActionDecisionKind.Pause, next_progress: { ...progress }, pause: value };
}

export class UvActionContext {
  private constructor(private readonly source: ActionContext, readonly action: Readonly<ActionOf<ActionType.Uv>>, readonly progress: Extract<UvProgress, { completed: false }>,
    readonly execution: NonNullable<ActionContext["execution_identity"]>, readonly total: bigint, readonly requested: bigint,
    readonly facts: readonly SavedTerminalActionFact[]) { Object.freeze(this); }

  static create(action: Readonly<ActionOf<ActionType.Uv>>, progress: UvProgress, input: ActionContext,
    definition?: ValidatedTaskDefinition): UvActionContext {
    const execution = input.execution_identity;
    check(execution !== undefined && validId(execution.unit_id).valid && validId(execution.operation_id).valid && validId(execution.pause_id).valid);
    const fixed = definition ?? ValidatedTaskDefinition.create(input.task);
    check(fixed !== undefined);
    const entity = fixed.current(input.task);
    check(entity !== undefined && validProgress(progress).valid);
    const task = entity.value, planned = task.plan.move_list[progress.action_index];
    check(!progress.completed && progress.pending_unit_id === null && task.action_index === progress.action_index
      && task.action_ids[progress.action_index] === progress.action_id && planned?.action === ActionType.Uv
      && planned.volume_ml === action.volume_ml && action.action === ActionType.Uv && task.status === TaskStatus.Running
      && task.pause === null && !task.cancel_intent && task.inflight_unit === null);
    check(progress.node_index < Number.MAX_SAFE_INTEGER);
    const requested = volumeMlToNl(action.volume_ml), total = quantizeVolumeNl(requested, task.snapshot.calibrations.UV);
    check(progress.total_steps === total.toString());
    check(progress.stage === UvStage.Pump || (progress.stage === UvStage.Inspect && progress.confirmed_steps === "0"));
    const copy = immutableActionContext(input, entity);
    return new UvActionContext(copy, immutableCopy(action), immutableCopy(progress), immutableCopy(execution), total, requested,
      Object.freeze(terminalActionFacts(copy.facts, execution.operation_id)));
  }

  get input(): ActionContext { return this.source; }

  pause(reason: Exclude<TaskPause["reason"], PauseReason.BudgetExhausted>, locked = false): PauseDecision {
    return pauseUv(this.progress, this.execution.pause_id, reason, locked);
  }

  pumpFact(): Readonly<{ fact: SavedTerminalActionFact; result: Extract<NativeResult, { operation: NativeOperation.PumpMove }> }> {
    check(this.facts.length === 1, UvActionErrorCode.InvalidFact);
    const fact = this.facts[0];
    check(fact !== undefined && validId(fact.event_id).valid && validObservation(fact.observation).valid
      && fact.observation.result.operation === NativeOperation.PumpMove, UvActionErrorCode.InvalidFact);
    return { fact, result: fact.observation.result };
  }
}

function resolveSourceBudget(base: UvActionContext) {
  const task = base.input.task.value, snapshot = task.snapshot, calibration = snapshot.calibrations.UV;
  const source = findUnique(snapshot.sources, (entry) => entry.source_id === snapshot.bindings.uv_pump && entry.active);
  if (source === undefined) return base.pause(PauseReason.SourceUnavailable);
  const budget = findUnique(task.budgets, (entry) => entry.action_id === base.progress.action_id && entry.action_index === base.progress.action_index);
  if (budget === undefined || budget.budget_nl !== base.requested.toString() || budget.calibration_id !== calibration.calibration_id
    || budget.calibration_version !== calibration.version || budget.used_steps !== "0" || budget.reserved_steps !== "0") {
    return base.pause(PauseReason.PreconditionFailed);
  }
  return { source, budget, calibration };
}
function resolveInventory(base: UvActionContext, source: ActionContext["task"]["value"]["snapshot"]["sources"][number]) {
  const inventory = findUnique(base.input.inventories, (entry) => entry.value.source_id === source.source_id);
  if (inventory === undefined || !validInventory(inventory).valid || inventory.value.batch_id !== source.batch_id
    || inventory.value.knowledge !== StateCertainty.Known || inventory.value.unresolved_effects.length !== 0) {
    return base.pause(PauseReason.SourceUnavailable);
  }
  const calibration = base.input.task.value.snapshot.calibrations.UV;
  const remaining = inventory.value.remaining, reserved = inventory.value.reserved;
  const remainingDenominator = BigInt(remaining.denominator), reservedDenominator = BigInt(reserved.denominator);
  const available = BigInt(remaining.numerator) * reservedDenominator - BigInt(reserved.numerator) * remainingDenominator;
  if (available * BigInt(calibration.reference_steps)
    < base.total * BigInt(calibration.reference_nl) * remainingDenominator * reservedDenominator) return base.pause(PauseReason.SourceUnavailable);
  return Object.freeze({ ...inventory, value: inventory.value });
}
function resolveReadyDevice(base: UvActionContext) {
  const entity = base.input.device;
  if (!validDevice(entity).valid) return base.pause(PauseReason.DeviceNotReady);
  const device = entity.value;
  if (entity.entity_id !== device.device_id || device.comm_state !== CommunicationState.Synced
    || device.communication_generation === null || device.mode !== MotionMode.Idle
    || !device.armed.value || device.unresolved_effects.length !== 0) return base.pause(PauseReason.DeviceNotReady);
  return device;
}
function resolveReadyUv(base: UvActionContext, device: ActionContext["device"]["value"]) {
  const uv = device.resources.UV, capability = device.capabilities.UV;
  const profile = base.input.task.value.snapshot.resource_profiles.UV;
  if (uv.resource_version === null || uv.reference.knowledge !== StateCertainty.Known || uv.reference.value === ReferenceKind.None
    || uv.position.knowledge !== StateCertainty.Known || !uv.stopped.value
    || !capability.value || !profile.capabilities.motion) return base.pause(PauseReason.DeviceNotReady);
  return { uv, profile, position: uv.position.value, resource_version: uv.resource_version };
}
function resolveDeviceMotion(base: UvActionContext) {
  const device = resolveReadyDevice(base);
  if ("kind" in device) return device;
  const ready = resolveReadyUv(base, device);
  if ("kind" in ready) return ready;
  const { uv, profile, position, resource_version } = ready;
  const delta = base.total * BigInt(profile.direction), target = BigInt(position) + delta;
  if (!withinUvMotion(base.total, delta, target, profile)) return base.pause(PauseReason.PreconditionFailed);
  return { device, uv, profile, delta, resource_version };
}
function withinUvMotion(total: bigint, delta: bigint, target: bigint, profile: ActionContext["task"]["value"]["snapshot"]["resource_profiles"]["UV"]): boolean {
  return delta >= -2_147_483_648n && delta <= 2_147_483_647n && total <= BigInt(profile.max_delta)
    && target >= BigInt(profile.min_position) && target <= BigInt(profile.max_position)
    && profile.speed_raw >= profile.min_speed && profile.speed_raw <= profile.max_speed && profile.speed_raw >= 1
    && profile.operation_timeout_ms <= 60000;
}

export class UvInspectContext {
  private constructor(private readonly source: UvActionContext, readonly sourceBudget: Exclude<ReturnType<typeof resolveSourceBudget>, PauseDecision>,
    readonly inventory: Exclude<ReturnType<typeof resolveInventory>, PauseDecision>, readonly motion: Exclude<ReturnType<typeof resolveDeviceMotion>, PauseDecision>) { Object.freeze(this); }

  static create(base: UvActionContext): UvInspectContext | PauseDecision {
    check(base.progress.stage === UvStage.Inspect);
    if (base.facts.length > 0) {
      const { result } = base.pumpFact();
      if (result.result_code !== TerminalCode.Ok) return base.pause(result.result_code === TerminalCode.Unknown ? PauseReason.DeviceUnknown : PauseReason.DeviceFailure, true);
      throw new UvActionError(UvActionErrorCode.InvalidProgress);
    }
    const sourceBudget = resolveSourceBudget(base);
    if ("kind" in sourceBudget) return sourceBudget;
    const inventory = resolveInventory(base, sourceBudget.source);
    if ("kind" in inventory) return inventory;
    const motion = resolveDeviceMotion(base);
    if ("kind" in motion) return motion;
    return new UvInspectContext(base, Object.freeze(sourceBudget), inventory, Object.freeze(motion));
  }

  get base(): UvActionContext { return this.source; }

  dependencies() {
    const { source } = this.sourceBudget, { device, resource_version } = this.motion;
    return { device_state_version: device.device_state_version, resource_versions: { [DeviceResource.Uv]: resource_version },
      platform_version: null, valve_version: null, liquid_path_version: null, sources: [{ source_id: source.source_id,
        batch_id: source.batch_id, source_version: source.version, inventory_id: this.inventory.entity_id, inventory_version: this.inventory.version }] };
  }
}

export class UvCompletionContext {
  private constructor(private readonly source: UvActionContext, readonly fact: SavedTerminalActionFact) { Object.freeze(this); }

  get base(): UvActionContext { return this.source; }

  static create(base: UvActionContext): UvCompletionContext | PauseDecision {
    check(base.progress.stage === UvStage.Pump);
    const { fact, result } = base.pumpFact();
    if (result.result_code !== TerminalCode.Ok) return base.pause(result.result_code === TerminalCode.Unknown ? PauseReason.DeviceUnknown : PauseReason.DeviceFailure, true);
    const delta = base.total * BigInt(base.input.task.value.snapshot.resource_profiles.UV.direction);
    check(result.effect === Effect.Full && result.payload.requested_steps === Number(delta) && result.payload.sent_steps === Number(delta)
      && result.payload.board_delta === Number(delta), UvActionErrorCode.InvalidFact);
    check(base.progress.confirmed_steps === base.total.toString());
    return new UvCompletionContext(base, fact);
  }
}
