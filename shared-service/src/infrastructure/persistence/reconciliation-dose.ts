import { TitrationStage } from "../../../../contracts/src/action-progress.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { CounterSource, MotionMode } from "../../../../contracts/src/device-results.js";
import { LiquidPathInvalidationReason } from "../../../../contracts/src/liquid-path.js";
import { PhysicalBasis, StateCertainty, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { ReconciliationItemKind } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationCase } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationSubmitInput } from "../../../../contracts/src/reconciliation-submit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { PauseReason, TaskStatus } from "../../../../contracts/src/task-state.js";
import { ActiveSegmentPhase } from "../../../../contracts/src/titration-progress.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import type { DurableFact } from "./business-commit-state.js";
import { NumericError, volumeMlToNl } from "../../domain/numeric.js";

export function isLockedUnknownDose(task: SimulationTaskEntity | undefined) {
  const value = task?.value;
  if (value?.status !== TaskStatus.Paused || !value.pause?.locked || value.pause.reason !== PauseReason.DeviceUnknown) return null;
  const { inflight_unit: unit, progress } = value;
  if (unit?.command.operation !== NativeOperation.PumpMove || unit.command.params.pump !== DeviceResource.Syringe
    || unit.command.params.delta_steps >= 0 || progress?.action !== ActionType.Titrate || progress.stage !== TitrationStage.Vision) return null;
  const segment = progress.active_segment;
  if (!segment || segment.operation_id !== unit.operation_id || segment.unit_id !== unit.unit_id || progress.dose_epoch !== null) return null;
  return { unit, progress, segment };
}

type EntityMap = ReadonlyMap<string, SimulationBusinessEntity>;
type DoseTask = NonNullable<ReturnType<typeof isLockedUnknownDose>> & Readonly<{ task: SimulationTaskEntity }>;

function doseTask(current: ReconciliationCase, entities: EntityMap): DoseTask | null {
  if (current.tasks.length !== 1 || current.operations.length !== 1 || current.inventories.length !== 0) return null;
  const entry = entities.get(`task/${current.tasks[0]!.task_id}`);
  const task = entry?.entity_kind === EntityKind.Task ? entry : undefined;
  const dose = isLockedUnknownDose(task);
  if (!task || !dose || current.operations[0]!.operation_id !== dose.unit.operation_id || !current.operations[0]!.event_id) return null;
  if ([task.version, task.value.task_version, task.value.progress_seq].some(version => version >= Number.MAX_SAFE_INTEGER)) return null;
  if ([...entities.values()].some(entity => entity.entity_kind === EntityKind.Inventory && entity.value.reserved.numerator !== "0")) return null;
  return { task, ...dose };
}

function matchesDeclarations(current: ReconciliationCase, input: ReconciliationSubmitInput, { task }: DoseTask): boolean {
  if (input.observations.length !== 3 || current.remaining_items.length !== 3) return false;
  const axis = input.observations.find(item => item.kind === ReconciliationItemKind.AxisReference);
  const syringe = input.observations.find(item => item.kind === ReconciliationItemKind.SyringeContents);
  const declared = input.observations.find(item => item.kind === ReconciliationItemKind.TargetContents);
  const action = task.value.plan.move_list[task.value.action_index];
  if (axis?.resource_id !== DeviceResource.Syringe || !syringe || !declared || action?.action !== ActionType.Titrate || action.target_tube !== declared.tube_id) return false;
  const target = task.value.snapshot.layout.targets.find(tube => tube.tube_id === declared.tube_id);
  if (!target) return false;
  try { return volumeMlToNl(declared.declared_current_volume_ml) <= volumeMlToNl(target.capacity_ml); }
  catch (cause) { if (cause instanceof NumericError) return false; throw cause; }
}

type VerifiedStop = Readonly<{ event_id: string; state_version: number }>;
export type DoseReconciliation = Readonly<{ dose: DoseTask; device: SimulationDeviceEntity; stop: VerifiedStop }>;
export function planDoseReconciliation(current: ReconciliationCase, input: ReconciliationSubmitInput, entities: EntityMap,
  facts: ReadonlyMap<string, DurableFact>): DoseReconciliation | null {
  const { stop_event_id, system_state_event_id } = current;
  if (!stop_event_id || !system_state_event_id || input.system_state_event_id?.toLowerCase() !== system_state_event_id) return null;
  const fact = facts.get(system_state_event_id)?.draft;
  if (fact?.event_type !== JournalEventType.DeviceObservation || fact.payload.observation.kind !== ObservationKind.SystemState
    || fact.payload.observation.state.mode !== MotionMode.Fault) return null;
  const dose = doseTask(current, entities), entity = entities.get(`device/${current.device_id}`);
  if (!dose || entity?.entity_kind !== EntityKind.Device || !matchesDeclarations(current, input, dose)) return null;
  const { device_state_version, liquid_path } = entity.value;
  if ([entity.version, device_state_version, liquid_path.version].some(version => version >= Number.MAX_SAFE_INTEGER)) return null;
  if (entity.value.unresolved_effects.some(id => id !== dose.unit.operation_id)) return null;
  return { dose, device: entity, stop: { event_id: stop_event_id, state_version: fact.payload.observation.state.state_version } };
}

function closeDevice(device: SimulationDeviceEntity, stop: VerifiedStop, receipt_id: string): SimulationDeviceEntity {
  const { value } = device, previous = value.liquid_path, device_state_version = value.device_state_version + 1;
  const board = { knowledge: StateCertainty.Known, basis: PhysicalBasis.BoardReported, evidence_ids: [stop.event_id],
    device_state_version, candidate: null, unknown_reason: null } as const;
  const unknown = { knowledge: StateCertainty.Unknown, value: null, basis: null, evidence_ids: [receipt_id],
    device_state_version, candidate: null, unknown_reason: PhysicalUnknownReason.OperationUnknown } as const;
  const knownEmpty = { ...board, basis: PhysicalBasis.OperatorDeclared, evidence_ids: [receipt_id],
    value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } } as const;
  const fields = { ...previous, version: previous.version + 1, syringe_contents: knownEmpty, last_source: null, skip_basis: null,
    invalidated_by: { operation_id: null, event_id: receipt_id, reason: LiquidPathInvalidationReason.OperationUnknown },
    evidence_ids: [...new Set([...previous.evidence_ids, receipt_id])] } as const;
  const liquid_path = previous.valve.output_us.knowledge === StateCertainty.Known
    ? { ...fields, knowledge: StateCertainty.Known, valve: { ...previous.valve, output_us: previous.valve.output_us } } as const
    : { ...fields, knowledge: StateCertainty.Unknown, valve: { ...previous.valve, output_us: previous.valve.output_us } } as const;
  return { ...device, version: device.version + 1, value: { ...value, device_state_version, protocol_state_version: stop.state_version,
    mode: MotionMode.Fault, armed: { ...board, value: false }, unresolved_effects: [], liquid_path,
    resources: { ...value.resources, SYRINGE: { resource_version: null, counter_source: CounterSource.Unknown,
      reference: unknown, position: unknown, board_position: unknown, stopped: { ...board, value: true } } } } };
}

function closeTask({ task, progress, segment }: DoseTask, recorded_at: string): SimulationTaskEntity {
  const { value } = task;
  const timestamp = new Date(Math.max(Date.parse(value.updated_at), Date.parse(recorded_at))).toISOString();
  return { ...task, version: task.version + 1, value: { ...value, status: TaskStatus.Failed, task_version: value.task_version + 1,
    progress_seq: value.progress_seq + 1, updated_at: timestamp, finished_at: timestamp, pause: null, inflight_unit: null,
    budgets: value.budgets.map(budget => ({ ...budget, reserved_steps: "0" })),
    progress: { ...progress, pending_unit_id: null, reserved_steps: "0",
      active_segment: { ...segment, reserved_steps: "0", phase: ActiveSegmentPhase.Unresolved } } } };
}

export function resolvedDose({ device, dose, stop }: DoseReconciliation, event_id: string, recorded_at: string) {
  return { device: closeDevice(device, stop, event_id), task: closeTask(dose, recorded_at) };
}
