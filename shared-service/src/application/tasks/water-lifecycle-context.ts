import { WaterStage } from "../../../../contracts/src/action-progress.js";
import type { WaterProgress } from "../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../contracts/src/common.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import type { LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { findUnique, immutableCopy, sameValue } from "../../domain/collections.js";
import { positionDependencyVersions } from "../actions/transfer-position.js";
import { intakeDependencyVersions } from "../actions/water-transfer-dependencies.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { requireWaterLifecycle as check, nextWaterLifecycleVersion as next, WaterLifecycleErrorCode as Code } from "./water-lifecycle-types.js";
import type { WaterLifecycleInput } from "./water-lifecycle-types.js";

type Parent = Extract<WaterProgress, { completed: false }>;
const validDevice = createValidator(SimulationDeviceEntitySchema), validId = createValidator(Uuid);
function parentState(task: SimulationTaskEntity, definition: ValidatedTaskDefinition) {
  const value = task.value, action = definition.plan.move_list[value.action_index], parent = value.progress;
  check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
  check(action?.action === ActionType.Water && parent?.action === ActionType.Water && !parent.completed);
  check(parent.action_index === value.action_index && parent.action_id === value.action_ids[value.action_index] && parent.pending_unit_id === null);
  return { parent, action };
}
function sourceBudget(task: SimulationTaskEntity, parent: Parent, requested: bigint) {
  const snapshot = task.value.snapshot, calibration = snapshot.calibrations.SYRINGE;
  const source = findUnique(snapshot.sources, value => value.source_id === snapshot.bindings.valve_water);
  check(source !== undefined && source.active && source.kind === SourceContainerKind.Fixed);
  check(parent.total_steps === quantizeVolumeNl(requested, calibration).toString() && BigInt(parent.delivered_steps) <= BigInt(parent.total_steps));
  const budget = findUnique(task.value.budgets, value => value.action_id === parent.action_id && value.action_index === parent.action_index);
  check(budget !== undefined && budget.budget_nl === requested.toString() && budget.calibration_id === calibration.calibration_id
    && budget.calibration_version === calibration.version && budget.used_steps === parent.delivered_steps && budget.reserved_steps === "0");
  return { source, budget_index: task.value.budgets.indexOf(budget) };
}
function readyPump(device: SimulationDeviceEntity, definition: ValidatedTaskDefinition): number {
  const value = device.value, pump = value.resources.SYRINGE, capability = value.capabilities.SYRINGE, profile = definition.snapshot.resource_profiles.SYRINGE;
  check(value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.mode === MotionMode.Idle
    && value.armed.knowledge === PhysicalKnowledge.Known && value.armed.value && value.unresolved_effects.length === 0, Code.PreconditionFailed);
  check(capability.knowledge === PhysicalKnowledge.Known && capability.value && profile.capabilities.motion
    && pump.reference.knowledge === PhysicalKnowledge.Known && pump.reference.value !== ReferenceKind.None
    && pump.position.knowledge === PhysicalKnowledge.Known && pump.stopped.knowledge === PhysicalKnowledge.Known && pump.stopped.value, Code.PreconditionFailed);
  check(pump.position.value >= profile.min_position && pump.position.value <= profile.max_position, Code.PreconditionFailed);
  return pump.position.value;
}
export function initialWaterProgress(definition: ValidatedTaskDefinition, action_index: number, node_id: string): Parent {
  check(definition instanceof ValidatedTaskDefinition && Number.isSafeInteger(action_index) && action_index >= 0);
  check(validId(node_id).valid, Code.InvalidIdentity);
  const action = definition.plan.move_list[action_index], action_id = definition.action_ids[action_index];
  check(action?.action === ActionType.Water && action_id !== undefined);
  return immutableCopy({ schema_version: 1, action: ActionType.Water, action_id, action_index, node_id, node_index: 0, pending_unit_id: null,
    stage: WaterStage.Inspect, completed: false, total_steps: quantizeVolumeNl(volumeMlToNl(action.volume_ml), definition.snapshot.calibrations.SYRINGE).toString(),
    delivered_steps: "0", batch_index: 0, batch_steps: "0", transfer_progress: null,
    dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } });
}
export class WaterLifecycleContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity, readonly device: SimulationDeviceEntity,
    readonly parent: Parent, readonly action: ReturnType<typeof parentState>["action"], readonly source: ReturnType<typeof sourceBudget>["source"], readonly budget_index: number,
    readonly path: Extract<LiquidPath, { knowledge: PhysicalKnowledge.Known }>, readonly position: number, readonly now_ms: number, readonly timestamp: string) { Object.freeze(this); }
  nextBatchIndex(): number {
    const parent = this.parent;
    if (parent.stage === WaterStage.Inspect) {
      check(parent.transfer_progress === null && parent.delivered_steps === "0" && parent.batch_steps === "0" && parent.batch_index === 0); return 0;
    }
    if (parent.stage === WaterStage.Aspirate) { this.completedIntake(); return parent.batch_index; }
    this.completedBatch(); return next(parent.batch_index);
  }
  private completedIntake() {
    const parent = this.parent, transfer = parent.transfer_progress, calibration = this.definition.snapshot.calibrations.SYRINGE, sources = parent.dependency_versions.sources;
    check(transfer !== null && transfer.stage === TransferStage.Done && transfer.pending_unit_id === null
      && transfer.direction === TransferDirection.Aspirate && transfer.location.kind === TransferLocationKind.Source && transfer.location.source_id === this.source.source_id);
    check(transfer.source_id === this.source.source_id && transfer.batch_id === this.source.batch_id && transfer.calibration_id === calibration.calibration_id
      && transfer.calibration_version === calibration.version && transfer.confirmed_steps === transfer.selected_steps && transfer.selected_steps === parent.batch_steps
      && BigInt(transfer.selected_steps) > 0n && BigInt(transfer.selected_steps) <= BigInt(parent.total_steps) - BigInt(parent.delivered_steps));
    check(sources.length === 1 && sources[0]?.source_id === this.source.source_id && sources[0].batch_id === this.source.batch_id
      && sources[0].source_version === this.source.version, Code.PreconditionFailed);
    check(sameValue(parent.dependency_versions, intakeDependencyVersions(this.device, sources)), Code.PreconditionFailed);
  }
  completedBatch() {
    const transfer = this.parent.transfer_progress, calibration = this.definition.snapshot.calibrations.SYRINGE;
    check(this.parent.stage === WaterStage.Dispense && transfer !== null && transfer.stage === TransferStage.Done && transfer.pending_unit_id === null);
    check(transfer.direction === TransferDirection.Dispense && transfer.location.kind === TransferLocationKind.Target && transfer.location.tube_id === this.action.target_tube);
    check(transfer.source_id === this.source.source_id && transfer.batch_id === this.source.batch_id && transfer.calibration_id === calibration.calibration_id
      && transfer.calibration_version === calibration.version && transfer.confirmed_steps === transfer.selected_steps && transfer.selected_steps === this.parent.batch_steps
      && BigInt(transfer.selected_steps) > 0n && BigInt(this.parent.delivered_steps) >= BigInt(transfer.selected_steps));
    check(sameValue(this.parent.dependency_versions, positionDependencyVersions(this.device)), Code.PreconditionFailed);
    return { ...transfer, location: transfer.location };
  }
  static create(input: WaterLifecycleInput, fixed?: ValidatedTaskDefinition): WaterLifecycleContext {
    const definition = fixed ?? ValidatedTaskDefinition.create(input.task); check(definition instanceof ValidatedTaskDefinition);
    const task = definition.current(input.task); check(task !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    const copied = immutableCopy({ task, device: input.device }), { parent, action } = parentState(copied.task, definition);
    const selected = sourceBudget(copied.task, parent, volumeMlToNl(action.volume_ml)), position = readyPump(copied.device, definition);
    const path = copied.device.value.liquid_path; check(path.knowledge === PhysicalKnowledge.Known, Code.PreconditionFailed);
    const contents = path.syringe_contents.value, numerator = BigInt(contents.volume_nl.numerator), denominator = BigInt(contents.volume_nl.denominator);
    check(numerator <= BigInt(definition.snapshot.actions.syringe_capacity_nl) * denominator, Code.PreconditionFailed);
    check(numerator === 0n || (contents.source_id === selected.source.source_id && contents.batch_id === selected.source.batch_id), Code.PreconditionFailed);
    check(Number.isSafeInteger(input.now_ms)); const date = new Date(input.now_ms); check(Number.isFinite(date.getTime()));
    return new WaterLifecycleContext(definition, copied.task, copied.device, parent, action, selected.source, selected.budget_index, path, position, input.now_ms, date.toISOString());
  }
}
