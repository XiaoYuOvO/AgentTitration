import type { NonVisualDecision } from "../../../../contracts/src/action-decision.js";
import type { UvProgress } from "../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../contracts/src/common.js";
import type { NonNegativeRationalValue } from "../../../../contracts/src/inventory.js";
import { singleMemberSettlementKey } from "../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import type { ExactRational } from "../../domain/numeric.js";
import type { ActionContext, ActionIdentity } from "../actions/action-command.js";
import { UvAction, UvActionError } from "../actions/uv-action.js";
import { UvTransitionError } from "./uv-task-types.js";
import type { UvEffectTransition } from "./uv-task-types.js";

function ensure(condition: boolean, code: UvTransitionError["code"] = "INVALID_STATE"): asserts condition {
  if (!condition) throw new UvTransitionError(code);
}
export function nextUvVersion(value: number): number {
  ensure(Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER);
  return value + 1;
}
export function adjustUvVolume(current: NonNegativeRationalValue, amount: ExactRational, sign: 1 | -1): NonNegativeRationalValue {
  const currentDenominator = BigInt(current.denominator), amountDenominator = BigInt(amount.denominator);
  const numerator = BigInt(current.numerator) * amountDenominator + BigInt(sign) * BigInt(amount.numerator) * currentDenominator;
  const denominator = currentDenominator * amountDenominator;
  ensure(numerator >= 0n && currentDenominator > 0n && amountDenominator > 0n);
  let divisor = numerator, remainder = denominator;
  while (remainder !== 0n) [divisor, remainder] = [remainder, divisor % remainder];
  return { numerator: (numerator / divisor).toString(), denominator: (denominator / divisor).toString() };
}

export function reserveUvTask(context: ActionContext, identity: ActionIdentity<"UV">): UvEffectTransition {
  const copied = structuredClone(context), task = copied.task, device = copied.device, value = task.value;
  const action = value.plan.move_list[0], execution = copied.execution_identity, validId = createValidator(Uuid);
  ensure(execution !== undefined && [execution.unit_id, execution.operation_id, execution.pause_id, identity.action_id, identity.node_id]
    .every((id) => validId(id).valid), "INVALID_IDENTITY");
  ensure(identity.action_index === 0 && value.action_ids.length === 1 && identity.action_id === value.action_ids[0]
    && task.entity_id === value.task_id && device.entity_id === device.value.device_id, "INVALID_IDENTITY");
  ensure(value.status === "accepted" && value.plan.move_list.length === 1 && action?.action === "UV" && value.action_index === 0
    && value.progress === null && value.inflight_unit === null && value.pause === null && !value.cancel_intent
    && value.started_at === null && value.finished_at === null && value.budgets.length === 1);
  const now = new Date(copied.now_ms).toISOString();
  const running: ActionContext = { ...copied, task: { ...task, value: { ...value, status: "running", started_at: now } } };
  const command = new UvAction();
  let progress: UvProgress, decision: NonVisualDecision;
  try {
    progress = command.initialProgress(action, identity, running);
    decision = command.next(action, progress, running);
  } catch (error) {
    if (error instanceof UvActionError) throw new UvTransitionError(error.code === "INVALID_FACT" ? "INVALID_FACT" : "INVALID_STATE");
    throw error;
  }
  if (decision.kind === "pause") throw new UvTransitionError("PRECONDITION_FAILED", decision.pause);
  ensure(decision.kind === "device" && decision.command.operation === "PMOVE" && decision.command.params.pump === "UV");
  const sourceId = value.snapshot.bindings.uv_pump;
  ensure(value.snapshot.sources.some((source) => source.source_id === sourceId && source.kind === "fixed" && source.active), "PRECONDITION_FAILED");
  const inventories = copied.inventories.filter((entry) => entry.value.source_id === sourceId), inventory = inventories[0];
  ensure(inventories.length === 1 && inventory !== undefined && inventory.value.knowledge === "known");
  const steps = BigInt(progress.total_steps), amount = nominalVolumeNl(steps, value.snapshot.calibrations.UV);
  const reserved = adjustUvVolume(inventory.value.reserved, amount, 1);
  adjustUvVolume(inventory.value.remaining, reserved, -1);
  const deviceVersion = nextUvVersion(device.value.device_state_version), uv = device.value.resources.UV;
  const unknown = { knowledge: "unknown" as const, value: null, basis: null, evidence_ids: [],
    device_state_version: deviceVersion, unknown_reason: "operation_unknown" as const };
  const position = uv.position.knowledge === "known" ? { ...unknown, candidate: {
    value: uv.position.value, basis: uv.position.basis, evidence_ids: uv.position.evidence_ids, device_state_version: uv.position.device_state_version,
  } } : uv.position;
  const boardPosition = uv.board_position.knowledge === "known" ? { ...unknown, candidate: {
    value: uv.board_position.value, basis: uv.board_position.basis, evidence_ids: uv.board_position.evidence_ids, device_state_version: uv.board_position.device_state_version,
  } } : uv.board_position;
  const stopped = uv.stopped.knowledge === "known" ? { ...unknown, candidate: {
    value: uv.stopped.value, basis: uv.stopped.basis, evidence_ids: uv.stopped.evidence_ids, device_state_version: uv.stopped.device_state_version,
  } } : uv.stopped;
  return { phase: "reserve", input_event_ids: [], settlement_keys: [singleMemberSettlementKey(execution.operation_id, "reserve")], action_result: null,
    changes: [
      { entity_kind: "task", entity_id: task.entity_id, expected_version: task.version,
        replacement: { ...task, version: nextUvVersion(task.version), value: { ...value, status: "running", started_at: now, updated_at: now,
          task_version: nextUvVersion(value.task_version), progress_seq: nextUvVersion(value.progress_seq),
          progress: { ...progress, pending_unit_id: decision.unit_id, dependency_versions: decision.dependency_versions }, inflight_unit: decision,
          budgets: value.budgets.map((budget) => ({ ...budget, reserved_steps: steps.toString() })),
        } } },
      { entity_kind: "device", entity_id: device.entity_id, expected_version: device.version,
        replacement: { ...device, version: nextUvVersion(device.version), value: { ...device.value, device_state_version: deviceVersion,
          resources: { ...device.value.resources, UV: { ...uv, position, board_position: boardPosition, stopped } },
        } } },
      { entity_kind: "inventory", entity_id: inventory.entity_id, expected_version: inventory.version,
        replacement: { ...inventory, version: nextUvVersion(inventory.version), value: { ...inventory.value, reserved } } },
    ],
  };
}
