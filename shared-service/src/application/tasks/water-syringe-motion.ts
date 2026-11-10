import { TerminalCode } from "../../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { DeviceStateEvidenceSchema } from "../../../../contracts/src/device-state-commit.js";
import type { DeviceUnit } from "../../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../../contracts/src/journal.js";
import type { LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import type { ResourcePhysicalState, SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { SavedActionFact } from "../actions/action-command.js";
import { requirePump, WaterPumpError, WaterPumpErrorCode } from "../actions/water-pump-context.js";
import type { WaterPumpParent } from "../actions/water-pump-context.js";
import { deviceStateCommandMatches, prepareDeviceStateCommit } from "../device/prepare-device-state.js";

export type WaterPumpUnit = DeviceUnit & Readonly<{ command: NativeCommandOf<NativeOperation.PumpMove>; next_progress: WaterPumpParent }>;
export type PumpDispatchBinding = Readonly<{ operation_id: string; unit_id: string; service_instance_id: string; communication_generation: string; pico_request_id: number }>;
export type SavedPumpObservation = Readonly<{ fact: SavedActionFact; receipt: DurableReceipt }>;
const validEvidence = createValidator(DeviceStateEvidenceSchema);
export function nextPumpVersion(value: number): number { requirePump(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER); return value + 1; }
export function updatedSyringeTask(task: SimulationTaskEntity, progress: WaterPumpParent, inflight_unit: WaterPumpUnit | null, now_ms: number): SimulationTaskEntity {
  requirePump(Number.isSafeInteger(now_ms)); const date = new Date(now_ms); requirePump(Number.isFinite(date.getTime()));
  return { ...task, version: nextPumpVersion(task.version), value: { ...task.value, task_version: nextPumpVersion(task.value.task_version),
    progress_seq: nextPumpVersion(task.value.progress_seq), updated_at: date.toISOString(), progress, inflight_unit } };
}
type PhysicalEvidence = Pick<Extract<ResourcePhysicalState["position"], { knowledge: PhysicalKnowledge.Known }>, "basis" | "evidence_ids" | "device_state_version">;
function reservedPhysical<T>(physical: PhysicalEvidence & Readonly<{ value: T }>, version: number) {
  return { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: version,
    candidate: { value: physical.value, basis: physical.basis, evidence_ids: physical.evidence_ids, device_state_version: physical.device_state_version },
    unknown_reason: PhysicalUnknownReason.OperationUnknown } as const;
}
export function reservedSyringeDevice(device: SimulationDeviceEntity, path: Extract<LiquidPath, { knowledge: PhysicalKnowledge.Known }>): SimulationDeviceEntity {
  const pump = device.value.resources.SYRINGE, version = nextPumpVersion(device.value.device_state_version);
  const syringe = { ...pump, position: pump.position.knowledge === PhysicalKnowledge.Known ? reservedPhysical(pump.position, version) : pump.position,
    board_position: pump.board_position.knowledge === PhysicalKnowledge.Known ? reservedPhysical(pump.board_position, version) : pump.board_position,
    stopped: pump.stopped.knowledge === PhysicalKnowledge.Known ? reservedPhysical(pump.stopped, version) : pump.stopped };
  return { ...device, version: nextPumpVersion(device.version), value: { ...device.value, device_state_version: version,
    resources: { ...device.value.resources, SYRINGE: syringe }, liquid_path: { ...path, version: nextPumpVersion(path.version), knowledge: PhysicalKnowledge.Unknown,
      syringe_contents: reservedPhysical(path.syringe_contents, version) } } };
}
function checkedEvidence(unit: WaterPumpUnit, baseline: SimulationDeviceEntity, binding: PumpDispatchBinding, saved: SavedPumpObservation) {
  const { event_id, ...fact } = saved.fact, checked = validEvidence({ event_id, fact });
  requirePump(checked.valid && event_id === saved.receipt.event_id, WaterPumpErrorCode.InvalidFact);
  requirePump(binding.operation_id === unit.operation_id && binding.unit_id === unit.unit_id
    && binding.communication_generation === baseline.value.communication_generation, WaterPumpErrorCode.InvalidIdentity);
  requirePump(fact.operation_id === unit.operation_id && fact.originating_service_instance_id === binding.service_instance_id
    && fact.originating_communication_generation === binding.communication_generation && fact.observed_communication_generation === binding.communication_generation
    && fact.pico_request_id === binding.pico_request_id, WaterPumpErrorCode.InvalidFact);
  const observation = checked.value.fact.observation;
  requirePump(observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.PumpMove
    && observation.result.result_code === TerminalCode.Ok, WaterPumpErrorCode.InvalidFact);
  requirePump(deviceStateCommandMatches(unit.command, observation, baseline.value), WaterPumpErrorCode.InvalidFact);
  return checked.value;
}
export function projectSyringeSuccess(before: SimulationDeviceEntity, current: SimulationDeviceEntity, unit: WaterPumpUnit,
  binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string) {
  const baseline = { ...before, version: current.version, value: { ...before.value,
    device_state_version: current.value.device_state_version, liquid_path: { ...before.value.liquid_path, version: current.value.liquid_path.version } } };
  const evidence = checkedEvidence(unit, baseline, binding, saved);
  try { return { device: prepareDeviceStateCommit({ device: baseline, evidence, commit_id }).changes[0].replacement, evidence }; }
  catch (cause) { throw new WaterPumpError(WaterPumpErrorCode.InvalidFact, { cause }); }
}
