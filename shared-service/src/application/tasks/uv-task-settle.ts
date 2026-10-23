import type { NonVisualDecision } from "../../../../contracts/src/action-decision.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import type { ActionContext } from "../actions/action-command.js";
import { UvAction, UvActionError } from "../actions/uv-action.js";
import { adjustUvVolume, nextUvVersion } from "./uv-task-reserve.js";
import { UvTransitionError } from "./uv-task-types.js";
import type { SavedUvObservation, UvDispatchBinding, UvEffectTransition } from "./uv-task-types.js";

function ensure(condition: boolean, code: UvTransitionError["code"] = "INVALID_STATE"): asserts condition {
  if (!condition) throw new UvTransitionError(code);
}

export function settleUvTask(context: ActionContext, dispatch: UvDispatchBinding, saved: SavedUvObservation): UvEffectTransition {
  const copied = structuredClone(context), task = copied.task, device = copied.device, value = task.value;
  const unit = value.inflight_unit, progress = value.progress, action = value.plan.move_list[0], execution = copied.execution_identity;
  ensure(value.status === "running" && !value.cancel_intent && value.pause === null && value.finished_at === null
    && value.plan.move_list.length === 1 && action?.action === "UV" && value.action_ids.length === 1 && value.action_index === 0
    && unit?.kind === "device" && unit.command.operation === "PMOVE" && unit.command.params.pump === "UV"
    && progress?.action === "UV" && progress.stage === "inspect" && !progress.completed && progress.confirmed_steps === "0");
  const pump = unit.next_progress, params = unit.command.params;
  ensure(execution !== undefined && execution.unit_id === unit.unit_id && execution.operation_id === unit.operation_id
    && dispatch.unit_id === unit.unit_id && dispatch.operation_id === unit.operation_id
    && task.entity_id === value.task_id && device.entity_id === device.value.device_id
    && progress.pending_unit_id === unit.unit_id && progress.node_id === unit.node_id && progress.action_id === value.action_ids[0]
    && progress.action_index === 0 && unit.plan_revision === value.plan_revision, "INVALID_IDENTITY");
  ensure(pump.action === "UV" && pump.stage === "pump" && !pump.completed && pump.pending_unit_id === null
    && pump.action_id === progress.action_id && pump.action_index === progress.action_index && pump.node_id === progress.node_id
    && pump.node_index === progress.node_index + 1 && pump.total_steps === progress.total_steps);
  const sourceId = value.snapshot.bindings.uv_pump, calibration = value.snapshot.calibrations.UV, profile = value.snapshot.resource_profiles.UV;
  const total = quantizeVolumeNl(volumeMlToNl(action.volume_ml), calibration), delta = total * BigInt(profile.direction);
  ensure(progress.total_steps === total.toString() && pump.confirmed_steps === total.toString()
    && params.delta_steps === Number(delta) && params.valve_version === 0
    && params.speed_raw === profile.speed_raw && params.timeout_ms === profile.operation_timeout_ms);
  const source = value.snapshot.sources.find((entry) => entry.source_id === sourceId && entry.active);
  const member = unit.member_effects[0], dependency = unit.dependency_versions.sources[0];
  ensure(source !== undefined && source.kind === "fixed" && unit.dependency_versions.sources.length === 1 && dependency !== undefined
    && member.member_index === 0 && member.origin === "task" && member.kind === "transfer"
    && member.source_id === sourceId && member.batch_id === source.batch_id
    && member.calibration_id === calibration.calibration_id && member.calibration_version === calibration.version
    && member.requested_steps === delta.toString() && member.destination.kind === "fixed" && member.destination.source_id === sourceId
    && member.liquid_path_effect === "preserve" && dependency.source_id === sourceId && dependency.batch_id === source.batch_id
    && dependency.source_version === source.version && unit.dependency_versions.resource_versions.UV === params.pump_version, "INVALID_IDENTITY");
  const inventories = copied.inventories.filter((entry) => entry.value.source_id === sourceId), inventory = inventories[0];
  ensure(inventories.length === 1 && inventory !== undefined && inventory.entity_id === dependency.inventory_id
    && inventory.value.batch_id === source.batch_id, "INVALID_IDENTITY");
  ensure(inventory.value.knowledge === "known" && inventory.value.unresolved_effects.length === 0
    && value.budgets.length === 1 && device.value.unresolved_effects.length === 0);
  const budget = value.budgets[0];
  ensure(budget !== undefined && budget.action_id === progress.action_id && budget.action_index === 0
    && budget.calibration_id === calibration.calibration_id && budget.calibration_version === calibration.version
    && budget.budget_nl === volumeMlToNl(action.volume_ml).toString()
    && budget.used_steps === "0" && budget.reserved_steps === total.toString());
  const fact = saved.fact;
  ensure(fact.operation_id === dispatch.operation_id && fact.originating_service_instance_id === dispatch.service_instance_id
    && fact.originating_communication_generation === dispatch.communication_generation
    && fact.observed_communication_generation === dispatch.communication_generation && fact.pico_request_id === dispatch.pico_request_id
    && device.value.comm_state === "SYNCED" && device.value.communication_generation === dispatch.communication_generation, "INVALID_IDENTITY");
  ensure(saved.receipt.event_id === fact.event_id && fact.observation.kind === "terminal"
    && fact.observation.result.operation === "PMOVE" && fact.observation.result.result_code === "OK", "INVALID_FACT");
  const result = fact.observation.result;
  ensure(result.effect === "F" && (result.basis === "SW" || result.basis === "BOARD")
    && result.payload.requested_steps === params.delta_steps && result.payload.sent_steps === params.delta_steps
    && result.payload.board_delta === params.delta_steps && Number.isInteger(result.payload.resource_version)
    && result.payload.resource_version > params.pump_version && result.payload.resource_version <= 2_147_483_647, "INVALID_FACT");
  const uv = device.value.resources.UV, position = uv.position;
  ensure(uv.resource_version === params.pump_version && position.knowledge === "unknown" && position.candidate !== null
    && position.unknown_reason === "operation_unknown" && position.device_state_version === device.value.device_state_version);
  const target = position.candidate.value + params.delta_steps;
  ensure(Number.isInteger(target) && target >= profile.min_position && target <= profile.max_position
    && target >= -2_147_483_648 && target <= 2_147_483_647);
  const deviceVersion = nextUvVersion(device.value.device_state_version);
  function known<T>(physicalValue: T, basis: "command_derived" | "board_reported" = "command_derived") {
    return { knowledge: "known" as const, value: physicalValue, basis, evidence_ids: [fact.event_id], device_state_version: deviceVersion,
      candidate: null, unknown_reason: null };
  }
  let boardPosition = uv.board_position;
  if (boardPosition.knowledge === "unknown" && boardPosition.candidate !== null && boardPosition.unknown_reason === "operation_unknown"
    && boardPosition.device_state_version === device.value.device_state_version) {
    const boardTarget = boardPosition.candidate.value + params.delta_steps;
    ensure(Number.isInteger(boardTarget) && boardTarget >= -2_147_483_648 && boardTarget <= 2_147_483_647);
    boardPosition = known(boardTarget, result.basis === "BOARD" && uv.counter_source === "ENCODER" ? "board_reported" : "command_derived");
  }
  const updatedDevice: SimulationDeviceEntity = { ...device, version: nextUvVersion(device.version), value: { ...device.value,
    device_state_version: deviceVersion, resources: { ...device.value.resources, UV: { ...uv, resource_version: result.payload.resource_version,
      position: known(target), board_position: boardPosition, stopped: known(true) } },
  } };
  const amount = nominalVolumeNl(total, calibration);
  const updatedInventory: SimulationInventoryEntity = { ...inventory, version: nextUvVersion(inventory.version), value: { ...inventory.value,
    remaining: adjustUvVolume(inventory.value.remaining, amount, -1), reserved: adjustUvVolume(inventory.value.reserved, amount, -1),
    basis: "command_derived", evidence_ids: [...new Set([...inventory.value.evidence_ids, fact.event_id])], device_state_version: deviceVersion,
  } };
  const budgets = [{ ...budget, used_steps: (BigInt(budget.used_steps) + total).toString(), reserved_steps: (BigInt(budget.reserved_steps) - total).toString() }];
  const pumping: SimulationTaskEntity = { ...task, value: { ...value, progress: pump, inflight_unit: null, budgets } };
  let done: NonVisualDecision;
  try {
    done = new UvAction().next(action, pump, { ...copied, task: pumping, device: updatedDevice,
      inventories: copied.inventories.map((entry) => entry.entity_id === updatedInventory.entity_id ? updatedInventory : entry), facts: [fact] });
  } catch (error) {
    if (error instanceof UvActionError) throw new UvTransitionError(error.code === "INVALID_FACT" ? "INVALID_FACT" : "INVALID_STATE");
    throw error;
  }
  if (done.kind === "pause") throw new UvTransitionError("PRECONDITION_FAILED", done.pause);
  ensure(done.kind === "done" && done.next_progress.action === "UV");
  const now = new Date(copied.now_ms).toISOString();
  const completed: SimulationTaskEntity = { ...task, version: nextUvVersion(task.version), value: { ...pumping.value,
    status: "succeeded", task_version: nextUvVersion(value.task_version), progress_seq: nextUvVersion(value.progress_seq),
    progress: done.next_progress, finished_at: now, updated_at: now,
  } };
  return { phase: "settle", input_event_ids: [fact.event_id], settlement_keys: [singleMemberSettlementKey(unit.operation_id, "settle")],
    action_result: done.result, changes: [
      { entity_kind: "task", entity_id: task.entity_id, expected_version: task.version, replacement: completed },
      { entity_kind: "device", entity_id: device.entity_id, expected_version: device.version, replacement: updatedDevice },
      { entity_kind: "inventory", entity_id: inventory.entity_id, expected_version: inventory.version, replacement: updatedInventory },
    ] };
}
