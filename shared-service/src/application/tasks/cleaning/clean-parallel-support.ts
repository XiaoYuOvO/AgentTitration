import type { ActiveAddProgress } from "../../../domain/active-action-progress.js";
import type { ActionContext } from "../../actions/action-command.js";
import type { StandaloneCleanContext } from "../../actions/standalone-clean-context.js";
import type { DeliveredPostCleanContext } from "../../actions/delivered-post-clean-context.js";
import type { ParallelUnit } from "../../../../../contracts/src/execution-unit.js";
import { EntityKind, Uuid } from "../../../../../contracts/src/common.js";
import { CounterSource, Effect, EvidenceBasis, TerminalCode } from "../../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../../contracts/src/device.js";
import { DeviceObservationRecordSchema } from "../../../../../contracts/src/device-observation.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import { PhysicalBasis, StateCertainty } from "../../../../../contracts/src/physical-state.js";
import type { ResourcePhysicalState, SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../../contracts/src/simulation-task.js";
import { SimulationInventoryEntitySchema } from "../../../../../contracts/src/inventory.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationEntityChange } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../actions/water-pump-context.js";
import { nextPumpVersion as next } from "../primitives/water-syringe-motion.js";
import type { PumpDispatchBinding, SavedPumpObservation, SyringeIntakeCurrent } from "../primitives/water-syringe-motion.js";

export type CleanPump = DeviceResource.Syringe | DeviceResource.Water;
export type CleanPumpCommand<P extends CleanPump> = NativeCommandOf<NativeOperation.PumpMove> & Readonly<{ params: NativeCommandOf<NativeOperation.PumpMove>["params"] & { pump: P } }>;
export type CleanPumpPair = readonly [CleanPumpCommand<DeviceResource.Syringe>, CleanPumpCommand<DeviceResource.Water>];
export type CleanParallelCommand = NativeCommandOf<NativeOperation.Parallel> & Readonly<{ params: { count: 2; members: CleanPumpPair } }>;
export type CleanParallelProgress = ActiveAddProgress | StandaloneCleanContext["progress"] | DeliveredPostCleanContext["progress"];
export type CleanParallelUnit<P extends CleanParallelProgress = ActiveAddProgress> = ParallelUnit & Readonly<{ command: CleanParallelCommand; next_progress: P }>;
export type CleanParallelInput = Pick<ActionContext, "task" | "device" | "inventories" | "now_ms"> & Readonly<{ execution_identity?: Readonly<{ unit_id: string; operation_id: string }> }>;
export type CleanParallelFacts = Readonly<{ members: readonly [SavedPumpObservation, SavedPumpObservation]; group: SavedPumpObservation }>;
export type CleanParallelTransition = Readonly<{ phase: EffectCommitPhase; action_result: null; input_event_ids: readonly string[]; settlement_keys: readonly [string, string];
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>, Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>, Extract<SimulationEntityChange, { entity_kind: EntityKind.Inventory }>] }>;
const validFact = createValidator(DeviceObservationRecordSchema.properties.payload), validId = createValidator(Uuid);
const validTask = createValidator(SimulationTaskEntitySchema), validDevice = createValidator(SimulationDeviceEntitySchema), validInventory = createValidator(SimulationInventoryEntitySchema);
function observation(saved: SavedPumpObservation, binding: PumpDispatchBinding) {
  const { event_id, ...fact } = saved.fact, checked = validFact(fact);
  check(checked.valid && validId(event_id).valid && event_id === saved.receipt.event_id, Code.InvalidFact);
  check(fact.operation_id === binding.operation_id && fact.originating_service_instance_id === binding.service_instance_id
    && fact.originating_communication_generation === binding.communication_generation && fact.observed_communication_generation === binding.communication_generation
    && fact.pico_request_id === binding.pico_request_id, Code.InvalidFact);
  return checked.value.observation;
}
function member(command: CleanPumpCommand<CleanPump>, saved: SavedPumpObservation, binding: PumpDispatchBinding, index: 0 | 1) {
  const value = observation(saved, binding); check(value.kind === ObservationKind.Member, Code.InvalidFact); const result = value.member;
  check(result.index === index && result.result_code === TerminalCode.Ok && result.effect === Effect.Full
    && (result.basis === EvidenceBasis.Software || result.basis === EvidenceBasis.Board), Code.InvalidFact);
  check(result.payload.requested_steps === command.params.delta_steps && result.payload.sent_steps === command.params.delta_steps
    && result.payload.board_delta === command.params.delta_steps && result.payload.resource_version > command.params.pump_version, Code.InvalidFact);
  return result;
}
export function checkedParallelFacts(unit: CleanParallelUnit<CleanParallelProgress>, before: SimulationDeviceEntity, binding: PumpDispatchBinding, facts: CleanParallelFacts) {
  check(binding.operation_id === unit.operation_id && binding.unit_id === unit.unit_id && binding.communication_generation === before.value.communication_generation, Code.InvalidIdentity);
  check(facts.members.length === 2, Code.InvalidFact);
  const saved = [facts.members[0], facts.members[1], facts.group] as const;
  check(new Set(saved.map(value => value.fact.event_id)).size === 3 && saved.every(value => value.receipt.storage_epoch === facts.group.receipt.storage_epoch), Code.InvalidFact);
  const group = observation(facts.group, binding);
  check(group.kind === ObservationKind.Terminal && group.result.operation === NativeOperation.Parallel && group.result.result_code === TerminalCode.Ok, Code.InvalidFact);
  check(group.result.effect === Effect.Full && (group.result.basis === EvidenceBasis.Software || group.result.basis === EvidenceBasis.Board), Code.InvalidFact);
  const members = [member(unit.command.params.members[0], facts.members[0], binding, 0), member(unit.command.params.members[1], facts.members[1], binding, 1)] as const;
  check(sameValue(group.result.payload.members, members), Code.InvalidFact); return members;
}
function known<const T>(value: T, event_id: string, version: number, basis = PhysicalBasis.CommandDerived) {
  return { knowledge: StateCertainty.Known, value, basis, evidence_ids: [event_id], device_state_version: version, candidate: null, unknown_reason: null } as const;
}
function projectPump(previous: ResourcePhysicalState, result: ReturnType<typeof member>, event_id: string, version: number): ResourcePhysicalState {
  const delta = result.payload.requested_steps, boardBasis = result.basis === EvidenceBasis.Board && previous.counter_source === CounterSource.Encoder ? PhysicalBasis.BoardReported : PhysicalBasis.CommandDerived;
  return { ...previous, resource_version: result.payload.resource_version,
    position: previous.position.knowledge === StateCertainty.Known ? known(previous.position.value + delta, event_id, version) : previous.position,
    board_position: previous.board_position.knowledge === StateCertainty.Known ? known(previous.board_position.value + delta, event_id, version, boardBasis) : previous.board_position,
    stopped: known(true, event_id, version) };
}
export function projectCleanParallel(before: SimulationDeviceEntity, current: SimulationDeviceEntity, members: ReturnType<typeof checkedParallelFacts>, facts: CleanParallelFacts): SimulationDeviceEntity {
  const version = next(current.value.device_state_version), path = before.value.liquid_path; check(path.knowledge === StateCertainty.Known);
  return { ...before, version: next(current.version), value: { ...before.value, device_state_version: version,
    resources: { ...before.value.resources, SYRINGE: projectPump(before.value.resources.SYRINGE, members[0], facts.members[0].fact.event_id, version),
      WATER: projectPump(before.value.resources.WATER, members[1], facts.members[1].fact.event_id, version) },
    liquid_path: { ...path, version: next(current.value.liquid_path.version), knowledge: StateCertainty.Known,
      syringe_contents: known({ volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null }, facts.members[0].fact.event_id, version),
      evidence_ids: [...new Set([...path.evidence_ids, ...facts.members.map(value => value.fact.event_id), facts.group.fact.event_id])] } } };
}
export function cleanParallelTransition(phase: EffectCommitPhase, unit: CleanParallelUnit<CleanParallelProgress>, before: Omit<SyringeIntakeCurrent, "now_ms">,
  after: Omit<SyringeIntakeCurrent, "now_ms">, input_event_ids: readonly string[]): CleanParallelTransition {
  check(validTask(after.task).valid && validDevice(after.device).valid && validInventory(after.inventory).valid);
  return immutableCopy({ phase, action_result: null, input_event_ids, settlement_keys: [`${unit.operation_id}/0/${phase}`, `${unit.operation_id}/1/${phase}`], changes: [
    { entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: after.task },
    { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: after.device },
    { entity_kind: EntityKind.Inventory, entity_id: before.inventory.entity_id, expected_version: before.inventory.version, replacement: after.inventory },
  ] });
}
