import { UvStage } from "../../../../../contracts/src/action-progress.js";
import { CommunicationState, Effect, EvidenceBasis, TerminalCode } from "../../../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../contracts/src/journal-schema.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { uvSettlementStatus } from "./uv-task-control.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { DeepReadonly } from "../../../../../contracts/src/common.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { DeviceObservationSchema } from "../../../../../contracts/src/device-observation.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { findUnique, immutableCopy } from "../../../domain/collections.js";
import { nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../../domain/numeric.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../../actions/action-command.js";
import { UvTransitionError, UvTransitionErrorCode } from "./uv-task-types.js";
import type { SavedUvObservation, UvDispatchBinding } from "./uv-task-types.js";

function ensure(condition: boolean, code: UvTransitionErrorCode = UvTransitionErrorCode.InvalidState): asserts condition {
  if (!condition) throw new UvTransitionError(code);
}

const validId = createValidator(Uuid), validObservation = createValidator(DeviceObservationSchema);
function resolveTaskAction(input: ActionContext) {
  const value = input.task.value, action = value.plan.move_list[value.action_index], action_id = value.action_ids[value.action_index];
  ensure(action?.action === ActionType.Uv && action_id !== undefined);
  const status = uvSettlementStatus(value, action_id);
  ensure(status !== null && value.finished_at === null);
  return { action, status };
}
function resolveReservation(input: ActionContext) {
  const { action, status } = resolveTaskAction(input), { inflight_unit: unit, progress } = input.task.value;
  ensure(unit?.kind === ExecutionUnitKind.Device && unit.command.operation === NativeOperation.PumpMove && unit.command.params.pump === DeviceResource.Uv);
  ensure(progress?.action === ActionType.Uv && progress.stage === UvStage.Inspect && progress.confirmed_steps === "0");
  return { unit, progress, action, status, params: unit.command.params };
}
type Reservation = ReturnType<typeof resolveReservation>;

function checkExecution(input: ActionContext, reservation: Reservation, dispatch: UvDispatchBinding): void {
  const { unit } = reservation, execution = input.execution_identity;
  ensure(execution !== undefined && execution.unit_id === unit.unit_id && execution.operation_id === unit.operation_id
    && dispatch.unit_id === unit.unit_id && dispatch.operation_id === unit.operation_id, UvTransitionErrorCode.InvalidIdentity);
  ensure(validId(execution.pause_id).valid);
  checkReservationIdentity(input, reservation);
}
function checkReservationIdentity(input: ActionContext, { unit, progress }: Reservation): void {
  ensure(input.device.entity_id === input.device.value.device_id && progress.pending_unit_id === unit.unit_id
    && progress.node_id === unit.node_id && progress.action_id === input.task.value.action_ids[input.task.value.action_index]
    && progress.action_index === input.task.value.action_index && unit.plan_revision === input.task.value.plan_revision, UvTransitionErrorCode.InvalidIdentity);
}
function resolvePumpProgress({ unit, progress }: Reservation) {
  const pump = unit.next_progress;
  ensure(pump.action === ActionType.Uv && pump.stage === UvStage.Pump && pump.pending_unit_id === null);
  ensure(pump.action_id === progress.action_id && pump.action_index === progress.action_index && pump.node_id === progress.node_id
    && pump.node_index === progress.node_index + 1 && pump.total_steps === progress.total_steps);
  return pump;
}
function resolveQuantity(input: ActionContext, reservation: Reservation, pump: ReturnType<typeof resolvePumpProgress>) {
  const snapshot = input.task.value.snapshot, calibration = snapshot.calibrations.UV, profile = snapshot.resource_profiles.UV;
  const requested = volumeMlToNl(reservation.action.volume_ml), total = quantizeVolumeNl(requested, calibration), delta = total * BigInt(profile.direction);
  const params = reservation.params;
  ensure(reservation.progress.total_steps === total.toString() && pump.confirmed_steps === total.toString()
    && params.delta_steps === Number(delta) && params.valve_version === 0
    && params.speed_raw === profile.speed_raw && params.timeout_ms === profile.operation_timeout_ms);
  return { calibration, profile, requested, total, delta, amount: nominalVolumeNl(total, calibration) };
}
type Quantity = ReturnType<typeof resolveQuantity>;

function resolveSource(input: ActionContext, reservation: Reservation, quantity: Quantity) {
  const snapshot = input.task.value.snapshot, sourceId = snapshot.bindings.uv_pump;
  const source = findUnique(snapshot.sources, entry => entry.source_id === sourceId && entry.active);
  const dependency = reservation.unit.dependency_versions.sources[0];
  ensure(source !== undefined && source.kind === SourceContainerKind.Fixed
    && reservation.unit.dependency_versions.sources.length === 1 && dependency !== undefined, UvTransitionErrorCode.InvalidIdentity);
  ensure(dependency.source_id === sourceId && dependency.batch_id === source.batch_id && dependency.source_version === source.version
    && reservation.unit.dependency_versions.resource_versions.UV === reservation.params.pump_version, UvTransitionErrorCode.InvalidIdentity);
  checkMember(reservation, quantity, source);
  return { source, dependency };
}
function checkMember(reservation: Reservation, quantity: Quantity, source: ReturnType<typeof resolveSource>["source"]): void {
  const member = reservation.unit.member_effects[0], { calibration, delta } = quantity;
  ensure(member.origin === MemberOrigin.Task && member.kind === MemberEffectKind.Transfer
    && member.source_id === source.source_id && member.batch_id === source.batch_id
    && member.calibration_id === calibration.calibration_id && member.calibration_version === calibration.version, UvTransitionErrorCode.InvalidIdentity);
  ensure(member.requested_steps === delta.toString() && member.destination.kind === EffectDestinationKind.Fixed
    && member.destination.source_id === source.source_id && member.liquid_path_effect === LiquidPathEffect.Preserve, UvTransitionErrorCode.InvalidIdentity);
}
function resolveInventory(input: ActionContext, { source, dependency }: ReturnType<typeof resolveSource>) {
  const inventory = findUnique(input.inventories, entry => entry.value.source_id === source.source_id);
  ensure(inventory !== undefined && inventory.entity_id === dependency.inventory_id
    && inventory.value.batch_id === source.batch_id, UvTransitionErrorCode.InvalidIdentity);
  ensure(inventory.value.knowledge === StateCertainty.Known && inventory.value.unresolved_effects.length === 0
    && input.device.value.unresolved_effects.length === 0);
  return { ...inventory, value: inventory.value };
}
function resolveBudget(input: ActionContext, reservation: Reservation, quantity: Quantity) {
  const value = input.task.value, budget = findUnique(value.budgets, entry => entry.action_index === value.action_index), { calibration, requested, total } = quantity;
  ensure(budget !== undefined && budget.action_id === reservation.progress.action_id
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version
    && budget.budget_nl === requested.toString() && budget.used_steps === "0" && budget.reserved_steps === total.toString());
  return budget;
}
function checkFactBinding(input: ActionContext, dispatch: UvDispatchBinding, fact: SavedUvObservation["fact"]): void {
  ensure(fact.operation_id === dispatch.operation_id && fact.originating_service_instance_id === dispatch.service_instance_id
    && fact.originating_communication_generation === dispatch.communication_generation
    && fact.observed_communication_generation === dispatch.communication_generation && fact.pico_request_id === dispatch.pico_request_id
    && input.device.value.comm_state === CommunicationState.Synced
    && input.device.value.communication_generation === dispatch.communication_generation, UvTransitionErrorCode.InvalidIdentity);
}
function resolveFact(input: ActionContext, dispatch: UvDispatchBinding, saved: SavedUvObservation) {
  const { fact, receipt } = saved;
  checkFactBinding(input, dispatch, fact);
  ensure(validId(fact.event_id).valid && validObservation(fact.observation).valid, UvTransitionErrorCode.InvalidFact);
  ensure(receipt.event_id === fact.event_id && fact.observation.kind === ObservationKind.Terminal
    && fact.observation.result.operation === NativeOperation.PumpMove && fact.observation.result.result_code === TerminalCode.Ok, UvTransitionErrorCode.InvalidFact);
  return { fact, result: fact.observation.result };
}
function checkResult(result: ReturnType<typeof resolveFact>["result"], reservation: Reservation): void {
  const { params } = reservation;
  ensure(result.effect === Effect.Full && (result.basis === EvidenceBasis.Software || result.basis === EvidenceBasis.Board)
    && result.payload.requested_steps === params.delta_steps && result.payload.sent_steps === params.delta_steps
    && result.payload.board_delta === params.delta_steps && Number.isInteger(result.payload.resource_version)
    && result.payload.resource_version > params.pump_version && result.payload.resource_version <= 2_147_483_647, UvTransitionErrorCode.InvalidFact);
}
function resolveTarget(device: SimulationDeviceEntity, reservation: Reservation, quantity: Quantity): number {
  const uv = device.value.resources.UV, position = uv.position;
  ensure(uv.resource_version === reservation.params.pump_version && position.knowledge === StateCertainty.Unknown && position.candidate !== null
    && position.unknown_reason === PhysicalUnknownReason.OperationUnknown && position.device_state_version === device.value.device_state_version);
  const target = position.candidate.value + Number(quantity.delta);
  ensure(Number.isInteger(target) && target >= quantity.profile.min_position && target <= quantity.profile.max_position
    && target >= -2_147_483_648 && target <= 2_147_483_647);
  return target;
}
function resolveBoardTarget(device: SimulationDeviceEntity, delta: bigint): number | null {
  const position = device.value.resources.UV.board_position;
  if (position.knowledge !== StateCertainty.Unknown || position.candidate === null
    || position.unknown_reason !== PhysicalUnknownReason.OperationUnknown || position.device_state_version !== device.value.device_state_version) return null;
  const target = position.candidate.value + Number(delta);
  ensure(Number.isInteger(target) && target >= -2_147_483_648 && target <= 2_147_483_647);
  return target;
}
function resolveSettlement(input: ActionContext, dispatch: UvDispatchBinding, saved: SavedUvObservation) {
  const reservation = resolveReservation(input);
  checkExecution(input, reservation, dispatch);
  const pump = resolvePumpProgress(reservation), quantity = resolveQuantity(input, reservation, pump);
  const source = resolveSource(input, reservation, quantity), inventory = resolveInventory(input, source), budget = resolveBudget(input, reservation, quantity);
  const { fact, result } = resolveFact(input, dispatch, saved);
  checkResult(result, reservation);
  const target = resolveTarget(input.device, reservation, quantity), boardTarget = resolveBoardTarget(input.device, quantity.delta);
  return { input, ...reservation, pump, ...quantity, ...source, inventory, budget, fact, result, target, boardTarget };
}

export class UvSettlementContext {
  private constructor(readonly state: DeepReadonly<ReturnType<typeof resolveSettlement>>) { Object.freeze(this); }

  static create(input: ActionContext, dispatch: UvDispatchBinding, saved: SavedUvObservation,
    definition?: ValidatedTaskDefinition): UvSettlementContext {
    const capture = ValidatedTaskDefinition.capture(input.task, definition);
    ensure(capture !== undefined);
    const { task: _task, ...dynamic } = input;
    const current = Object.freeze({ task: capture.task, ...immutableCopy(dynamic) });
    const { input: _current, ...settled } = resolveSettlement(current, dispatch, saved);
    return new UvSettlementContext(Object.freeze({ input: current, ...immutableCopy(settled) }));
  }
}
