import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { CounterSource, EvidenceBasis } from "../../../../../contracts/src/device-results.js";
import { PhysicalBasis } from "../../../../../contracts/src/inventory.js";
import { EntityKind } from "../../../../../contracts/src/common.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import type { DoneDecision } from "../../../../../contracts/src/action-decision.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationInventoryEntity } from "../../../../../contracts/src/inventory.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { ActionContext } from "../../actions/action-command.js";
import { completeUvAction } from "../../actions/uv-completion.js";
import { rethrowUvActionError } from "./uv-action-error.js";
import { validateUvActionDecision } from "../../actions/validated-uv-decision.js";
import { adjustUvVolume, nextUvVersion } from "./uv-task-reserve.js";
import { UvTransitionError, UvTransitionErrorCode } from "./uv-task-types.js";
import type { SavedUvObservation, UvDispatchBinding, UvEffectTransition } from "./uv-task-types.js";
import { UvSettlementContext } from "./uv-settlement-context.js";

function settleDevice(context: UvSettlementContext): SimulationDeviceEntity {
  const { input, fact, result, target, boardTarget } = context.state, device = input.device, uv = device.value.resources.UV;
  const deviceVersion = nextUvVersion(device.value.device_state_version);
  function known<T>(value: T, basis: PhysicalBasis.CommandDerived | PhysicalBasis.BoardReported = PhysicalBasis.CommandDerived) {
    return { knowledge: StateCertainty.Known as const, value, basis, evidence_ids: [fact.event_id], device_state_version: deviceVersion,
      candidate: null, unknown_reason: null };
  }
  const basis = result.basis === EvidenceBasis.Board && uv.counter_source === CounterSource.Encoder ? PhysicalBasis.BoardReported : PhysicalBasis.CommandDerived;
  const boardPosition = boardTarget === null ? uv.board_position : known(boardTarget, basis);
  return { ...device, version: nextUvVersion(device.version), value: { ...device.value,
    device_state_version: deviceVersion, resources: { ...device.value.resources, UV: { ...uv, resource_version: result.payload.resource_version,
      position: known(target), board_position: boardPosition, stopped: known(true) } },
  } };
}
function settleInventory(context: UvSettlementContext, deviceVersion: number): SimulationInventoryEntity {
  const { inventory, amount, fact } = context.state;
  return { ...inventory, version: nextUvVersion(inventory.version), value: { ...inventory.value,
    remaining: adjustUvVolume(inventory.value.remaining, amount, -1), reserved: adjustUvVolume(inventory.value.reserved, amount, -1),
    basis: PhysicalBasis.CommandDerived, evidence_ids: [...new Set([...inventory.value.evidence_ids, fact.event_id])], device_state_version: deviceVersion,
  } };
}
function completionDecision(context: UvSettlementContext): DoneDecision {
  const { pump, fact, input } = context.state;
  try {
    const done = validateUvActionDecision(pump, input, completeUvAction(pump, fact.event_id, input.now_ms));
    if (done.kind !== ActionDecisionKind.Done) throw new UvTransitionError(UvTransitionErrorCode.InvalidState);
    return done;
  } catch (error) {
    rethrowUvActionError(error);
  }
}
function settleTask(context: UvSettlementContext) {
  const { input, budget, total, pump, status } = context.state, task = input.task, value = task.value;
  const budgets = value.budgets.map(entry => entry.action_id === budget.action_id ? { ...budget, used_steps: (BigInt(budget.used_steps) + total).toString(), reserved_steps: (BigInt(budget.reserved_steps) - total).toString() } : entry);
  const pumping: SimulationTaskEntity = { ...task, value: { ...value, progress: pump, inflight_unit: null, budgets } };
  const done = completionDecision(context), now = new Date(input.now_ms).toISOString();
  const next = status === TaskStatus.Succeeded && value.action_index + 1 < value.plan.move_list.length;
  const completed: SimulationTaskEntity = { ...task, version: nextUvVersion(task.version), value: { ...pumping.value,
    status: next ? TaskStatus.Running : status, action_index: value.action_index + (next ? 1 : 0), task_version: nextUvVersion(value.task_version), progress_seq: nextUvVersion(value.progress_seq),
    progress: next ? null : done.result.progress, finished_at: next || status === TaskStatus.Paused ? null : now, updated_at: now,
  } };
  return { completed, result: done.result };
}
export function settleUvTask(input: ActionContext, dispatch: UvDispatchBinding, saved: SavedUvObservation, definition?: ValidatedTaskDefinition): UvEffectTransition {
  const context = UvSettlementContext.create(input, dispatch, saved, definition);
  const { input: { task, device }, inventory, fact, unit } = context.state;
  const updatedDevice = settleDevice(context), updatedInventory = settleInventory(context, updatedDevice.value.device_state_version);
  const { completed, result } = settleTask(context);
  return { phase: EffectCommitPhase.Settle, input_event_ids: [fact.event_id], settlement_keys: [singleMemberSettlementKey(unit.operation_id, EffectCommitPhase.Settle)],
    action_result: result, changes: [
      { entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: completed },
      { entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: device.version, replacement: updatedDevice },
      { entity_kind: EntityKind.Inventory, entity_id: inventory.entity_id, expected_version: inventory.version, replacement: updatedInventory },
    ] };
}
