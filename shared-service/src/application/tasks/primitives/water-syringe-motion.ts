import type { ActionProgress } from "../../../../../contracts/src/action-progress.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationEntityChange } from "../../../../../contracts/src/simulation-commit.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../../contracts/src/simulation-task.js";
import { immutableCopy } from "../../../domain/collections.js";
import { TerminalCode } from "../../../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema } from "../../../../../contracts/src/device-state-commit.js";
import type { DeviceUnit, ExecutionUnit } from "../../../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { LiquidPath } from "../../../../../contracts/src/liquid-path.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../../../contracts/src/physical-state.js";
import type { ResourcePhysicalState, SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { SavedActionFact } from "../../actions/action-command.js";
import { requirePump, PumpContextError, PumpContextErrorCode } from "../../actions/water-pump-context.js";
import type { WaterPumpParent } from "../../actions/water-pump-context.js";
import { deviceStateCommandMatches, prepareDeviceStateCommit } from "../../device/prepare-device-state.js";

export type SyringePumpUnit<P extends ActionProgress = ActionProgress> = DeviceUnit & Readonly<{ command: NativeCommandOf<NativeOperation.PumpMove>; next_progress: P }>;
export type WaterPumpUnit = SyringePumpUnit<WaterPumpParent>;
export type SyringeIntakeCurrent = Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity; inventory: SimulationInventoryEntity; now_ms: number }>;
export type SyringeIntakeTransition = Readonly<{ phase: EffectCommitPhase; action_result: null; input_event_ids: readonly string[]; settlement_keys: readonly [string];
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>, Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>,
    Extract<SimulationEntityChange, { entity_kind: EntityKind.Inventory }>] }>;
export type PumpDispatchBinding = Readonly<{ operation_id: string; unit_id: string; service_instance_id: string; communication_generation: string; pico_request_id: number }>;
export type SavedPumpObservation = Readonly<{ fact: SavedActionFact; receipt: DurableReceipt }>;
const validEvidence = createValidator(DeviceStateEvidenceSchema), validTask = createValidator(SimulationTaskEntitySchema);
const validDevice = createValidator(SimulationDeviceEntitySchema), validInventory = createValidator(SimulationInventoryEntitySchema);
export function intakePumpTransition(phase: EffectCommitPhase, unit: SyringePumpUnit, before: Omit<SyringeIntakeCurrent, "now_ms">,
  after: Omit<SyringeIntakeCurrent, "now_ms">, input_event_ids: readonly string[]): SyringeIntakeTransition {
  requirePump(validTask(after.task).valid && validDevice(after.device).valid && validInventory(after.inventory).valid);
  return immutableCopy({ phase, action_result: null, input_event_ids, settlement_keys: [singleMemberSettlementKey(unit.operation_id, phase)], changes: [
    { entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: after.task },
    { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: after.device },
    { entity_kind: EntityKind.Inventory, entity_id: before.inventory.entity_id, expected_version: before.inventory.version, replacement: after.inventory },
  ] });
}
export function nextPumpVersion(value: number): number { requirePump(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1; }
export function updatedSyringeTask<P extends ActionProgress>(task: SimulationTaskEntity, progress: P, inflight_unit: (ExecutionUnit & Readonly<{ next_progress: P }>) | null, now_ms: number): SimulationTaskEntity {
  requirePump(Number.isSafeInteger(now_ms)); const date = new Date(now_ms); requirePump(Number.isFinite(date.getTime()));
  return { ...task, version: nextPumpVersion(task.version), value: { ...task.value, task_version: nextPumpVersion(task.value.task_version),
    progress_seq: nextPumpVersion(task.value.progress_seq), updated_at: date.toISOString(), progress, inflight_unit } };
}
type PhysicalEvidence = Pick<Extract<ResourcePhysicalState["position"], { knowledge: StateCertainty.Known }>, "basis" | "evidence_ids" | "device_state_version">;
function reservedPhysical<T>(physical: PhysicalEvidence & Readonly<{ value: T }>, version: number) {
  return { knowledge: StateCertainty.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: version,
    candidate: { value: physical.value, basis: physical.basis, evidence_ids: physical.evidence_ids, device_state_version: physical.device_state_version },
    unknown_reason: PhysicalUnknownReason.OperationUnknown } as const;
}
export function reservedPumpResource(pump: ResourcePhysicalState, version: number): ResourcePhysicalState {
  return { ...pump, position: pump.position.knowledge === StateCertainty.Known ? reservedPhysical(pump.position, version) : pump.position,
    board_position: pump.board_position.knowledge === StateCertainty.Known ? reservedPhysical(pump.board_position, version) : pump.board_position,
    stopped: pump.stopped.knowledge === StateCertainty.Known ? reservedPhysical(pump.stopped, version) : pump.stopped };
}
export function reservedSyringeDevice(device: SimulationDeviceEntity, path: Extract<LiquidPath, { knowledge: StateCertainty.Known }>): SimulationDeviceEntity {
  const version = nextPumpVersion(device.value.device_state_version), syringe = reservedPumpResource(device.value.resources.SYRINGE, version);
  return { ...device, version: nextPumpVersion(device.version), value: { ...device.value, device_state_version: version,
    resources: { ...device.value.resources, SYRINGE: syringe }, liquid_path: { ...path, version: nextPumpVersion(path.version), knowledge: StateCertainty.Unknown,
      syringe_contents: reservedPhysical(path.syringe_contents, version) } } };
}
function checkedEvidence(unit: SyringePumpUnit, baseline: SimulationDeviceEntity, binding: PumpDispatchBinding, saved: SavedPumpObservation) {
  const { event_id, ...fact } = saved.fact, checked = validEvidence({ event_id, fact });
  requirePump(checked.valid && event_id === saved.receipt.event_id, PumpContextErrorCode.InvalidFact);
  requirePump(binding.operation_id === unit.operation_id && binding.unit_id === unit.unit_id
    && binding.communication_generation === baseline.value.communication_generation, PumpContextErrorCode.InvalidIdentity);
  requirePump(fact.operation_id === unit.operation_id && fact.originating_service_instance_id === binding.service_instance_id
    && fact.originating_communication_generation === binding.communication_generation && fact.observed_communication_generation === binding.communication_generation
    && fact.pico_request_id === binding.pico_request_id, PumpContextErrorCode.InvalidFact);
  const observation = checked.value.fact.observation;
  requirePump(observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.PumpMove
    && observation.result.result_code === TerminalCode.Ok, PumpContextErrorCode.InvalidFact);
  requirePump(deviceStateCommandMatches(unit.command, observation, baseline.value), PumpContextErrorCode.InvalidFact);
  return checked.value;
}
export function projectSyringeSuccess(before: SimulationDeviceEntity, current: SimulationDeviceEntity, unit: SyringePumpUnit,
  binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string) {
  const baseline = { ...before, version: current.version, value: { ...before.value,
    device_state_version: current.value.device_state_version, liquid_path: { ...before.value.liquid_path, version: current.value.liquid_path.version } } };
  const evidence = checkedEvidence(unit, baseline, binding, saved);
  try { return { device: prepareDeviceStateCommit({ device: baseline, evidence, commit_id }).changes[0].replacement, evidence }; }
  catch (cause) { throw new PumpContextError(PumpContextErrorCode.InvalidFact, { cause }); }
}
