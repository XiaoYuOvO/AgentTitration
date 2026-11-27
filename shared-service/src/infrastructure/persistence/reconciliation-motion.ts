import { EntityKind } from "../../../../contracts/src/common.js";
import { CounterSource, MotionMode } from "../../../../contracts/src/device-results.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { LiquidPathInvalidationReason, type LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { PhysicalBasis, PhysicalUnknownReason, StateCertainty } from "../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { ReconciliationItemKind as Kind, type ReconciliationCase } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationSubmitInput } from "../../../../contracts/src/reconciliation-submit.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { NumericError, volumeMlToNl } from "../../domain/numeric.js";
import type { DurableFact } from "./business-commit-state.js";
import { stockUpdate } from "./reconciliation-stock.js";

const transfer = new Set([ActionType.Clean, ActionType.Add, ActionType.Dropwise, ActionType.Water]);
type Entities = ReadonlyMap<string, SimulationBusinessEntity>;
export function interruptedTransfer(task: SimulationTaskEntity) {
  const { plan, action_index, status, pause } = task.value;
  const action = plan.move_list[action_index];
  return !!action && transfer.has(action.action) && (status === TaskStatus.Interrupted || status === TaskStatus.Paused && pause?.locked === true);
}
function verifiedSystem(current: ReconciliationCase, input: ReconciliationSubmitInput, facts: ReadonlyMap<string, DurableFact>) {
  if (!current.stop_event_id || !current.system_state_event_id || input.system_state_event_id?.toLowerCase() !== current.system_state_event_id) return null;
  const fact = facts.get(current.system_state_event_id)?.draft;
  if (fact?.event_type !== JournalEventType.DeviceObservation || fact.payload.observation.kind !== ObservationKind.SystemState) return null;
  const state = fact.payload.observation.state;
  return [MotionMode.Fault, MotionMode.Hold].includes(state.mode) && !state.armed && !state.active_count && !state.active_id && !state.active_control_id ? state : null;
}
function boundTransfer(current: ReconciliationCase, entities: Entities) {
  if (current.tasks.length !== 1 || !current.operations.length) return null;
  const task = entities.get("task/" + current.tasks[0]!.task_id), device = entities.get("device/" + current.device_id);
  if (device?.entity_kind !== EntityKind.Device || task?.entity_kind !== EntityKind.Task || !interruptedTransfer(task)) return null;
  if (current.operations.some(op => !op.event_id || op.task_id !== task.entity_id) || [...entities.values()].some(entity => entity.entity_kind === EntityKind.Task
    && entity.entity_id !== task.entity_id && [TaskStatus.Accepted, TaskStatus.Running, TaskStatus.Paused, TaskStatus.Pausing, TaskStatus.Cancelling].includes(entity.value.status))) return null;
  if ([device.version, device.value.device_state_version, device.value.liquid_path.version, task.version, task.value.task_version, task.value.progress_seq].some(v => v >= Number.MAX_SAFE_INTEGER)) return null;
  return { task, device };
}
export function planMotionReconciliation(current: ReconciliationCase, input: ReconciliationSubmitInput, entities: Entities, facts: ReadonlyMap<string, DurableFact>) {
  const state = verifiedSystem(current, input, facts), bound = boundTransfer(current, entities);
  if (!state || !bound || current.remaining_items.length !== input.observations.length ||
    current.remaining_items.some(item => item.kind === Kind.Stopped || item.kind === Kind.HistoricalEffect)) return null;
  const { task, device } = bound;
  const ids = new Set(current.operations.map(op => op.operation_id)), stocks = [];
  for (const row of input.observations) {
    if (row.kind === Kind.SourceStock) {
      const update = stockUpdate(row, entities, task.value.snapshot.sources, ids);
      if (!update) return null;
      stocks.push(update);
    }
    if (row.kind === Kind.TargetContents) {
      const target = task.value.snapshot.layout.targets.find(t => t.tube_id === row.tube_id);
      try { if (!target || volumeMlToNl(row.declared_current_volume_ml) > volumeMlToNl(target.capacity_ml)) return null; }
      catch (error) { if (error instanceof NumericError) return null; throw error; }
    }
  }
  return { task, device, state, input, stocks };
}

export function resolveMotion(plan: NonNullable<ReturnType<typeof planMotionReconciliation>>, event_id: string, recorded_at: string) {
  const { task, device, state, input } = plan, value = device.value, path = value.liquid_path;
  const device_state_version = value.device_state_version + 1, evidence_ids = [event_id];
  const unknown = { knowledge: StateCertainty.Unknown, value: null, basis: null, candidate: null, unknown_reason: PhysicalUnknownReason.OperationUnknown, evidence_ids, device_state_version } as const;
  const stopped = { ...unknown, knowledge: StateCertainty.Known, basis: PhysicalBasis.BoardReported, value: true, unknown_reason: null, evidence_ids: [input.system_state_event_id!] } as const;
  const resources = { ...value.resources };
  for (const observation of input.observations) if (observation.kind === Kind.AxisReference) {
    resources[observation.resource_id] = { reference: unknown, position: unknown, board_position: unknown, resource_version: null, counter_source: CounterSource.Unknown, stopped };
  }
  const empty = input.observations.some(o => o.kind === Kind.SyringeContents);
  const valve = input.observations.some(o => o.kind === Kind.ValveState) ? { ...path.valve, output_us: unknown, valve_version: null } : path.valve;
  const contents = empty ? { ...stopped, basis: PhysicalBasis.OperatorDeclared, evidence_ids,
    value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } } as const : path.syringe_contents;
  const liquid = { ...path, version: path.version + 1, valve, syringe_contents: contents, last_source: null, skip_basis: null,
    evidence_ids: [...new Set([...path.evidence_ids, event_id])], invalidated_by: { operation_id: null, event_id, reason: LiquidPathInvalidationReason.OperationUnknown } };
  const liquid_path: LiquidPath = contents.knowledge === StateCertainty.Unknown
    ? { ...liquid, knowledge: StateCertainty.Unknown, syringe_contents: contents }
    : valve.output_us.knowledge === StateCertainty.Unknown
      ? { ...liquid, knowledge: StateCertainty.Unknown, valve: { ...valve, output_us: valve.output_us }, syringe_contents: contents }
      : { ...liquid, knowledge: StateCertainty.Known, valve: { ...valve, output_us: valve.output_us }, syringe_contents: contents };
  const updated: SimulationDeviceEntity = { ...device, version: device.version + 1, value: { ...value, device_state_version, protocol_state_version: state.state_version,
    mode: state.mode, armed: { ...stopped, value: false }, unresolved_effects: [], resources, liquid_path } };
  const t = task.value, timestamp = new Date(Math.max(Date.parse(t.updated_at), Date.parse(recorded_at))).toISOString();
  return { device: updated, task: { ...task, version: task.version + 1, value: { ...t, task_version: t.task_version + 1, progress_seq: t.progress_seq + 1,
    updated_at: timestamp, finished_at: t.finished_at ?? timestamp, status: t.status === TaskStatus.Interrupted ? t.status : TaskStatus.Failed,
    inflight_unit: null, pause: null, budgets: t.budgets.map(b => ({ ...b, reserved_steps: "0" })),
    progress: t.progress && { ...t.progress, pending_unit_id: null } } } };
}
