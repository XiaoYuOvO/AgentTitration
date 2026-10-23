import type { DoneDecision, NonVisualDecision, PauseDecision } from "../../../../contracts/src/action-decision.js";
import type { UvProgress } from "../../../../contracts/src/action-progress.js";
import { Uuid } from "../../../../contracts/src/common.js";
import type { ActionOf } from "../../../../contracts/src/plan.js";
import type { TaskPause } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import { ActionCommand } from "./action-command.js";
import type { ActionContext, ActionIdentity, SavedActionFact } from "./action-command.js";

const validId = createValidator(Uuid);
export class UvActionError extends Error {
  constructor(readonly code: "INVALID_PROGRESS" | "INVALID_FACT") { super(code); this.name = "UvActionError"; }
}
function check(condition: boolean, code: UvActionError["code"] = "INVALID_PROGRESS"): asserts condition {
  if (!condition) throw new UvActionError(code);
}
function pause(progress: UvProgress, pause_id: string, reason: Exclude<TaskPause["reason"], "budget_exhausted">, locked = false): PauseDecision {
  const required_items: TaskPause["required_items"] = reason === "device_not_ready" ? [{ kind: "device_ready" }] : [];
  const fields = { pause_id, action_id: progress.action_id, reason, reconciliation_id: null, required_items };
  const value: TaskPause = locked
    ? { ...fields, locked: true, allowed_operations: ["cancel", "reconcile"] }
    : { ...fields, locked: false, allowed_operations: ["resume", "cancel"] };
  return { schema_version: 1, kind: "pause", next_progress: { ...progress }, pause: value };
}
function terminalFacts(context: ActionContext, operation_id: string): readonly SavedActionFact[] {
  return context.facts.filter((fact) => fact.operation_id === operation_id && fact.observation.kind === "terminal");
}

export class UvAction extends ActionCommand<"UV"> {
  readonly action = "UV";

  initialProgress(action: Readonly<ActionOf<"UV">>, identity: ActionIdentity<"UV">, context: ActionContext): UvProgress {
    const total = quantizeVolumeNl(volumeMlToNl(action.volume_ml), context.task.value.snapshot.calibrations.UV);
    return { schema_version: 1, action: this.action, ...identity, node_index: 0, stage: "inspect", completed: false,
      total_steps: total.toString(), confirmed_steps: "0", pending_unit_id: null,
      dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null,
        valve_version: null, liquid_path_version: null, sources: [] } };
  }

  next(action: Readonly<ActionOf<"UV">>, progress: UvProgress, context: ActionContext): NonVisualDecision {
    const task = context.task.value, execution = context.execution_identity;
    check(execution !== undefined && validId(execution.unit_id).valid && validId(execution.operation_id).valid && validId(execution.pause_id).valid);
    const planned = task.plan.move_list[progress.action_index];
    check(!progress.completed && progress.pending_unit_id === null && task.action_index === progress.action_index
      && task.action_ids[progress.action_index] === progress.action_id && planned?.action === "UV" && planned.volume_ml === action.volume_ml
      && validId(progress.node_id).valid && task.status === "running" && task.pause === null && !task.cancel_intent && task.inflight_unit === null);
    check(Number.isSafeInteger(progress.node_index) && progress.node_index >= 0 && progress.node_index < Number.MAX_SAFE_INTEGER);
    const calibration = task.snapshot.calibrations.UV, requested = volumeMlToNl(action.volume_ml);
    const total = quantizeVolumeNl(requested, calibration);
    check(progress.total_steps === total.toString());
    const facts = terminalFacts(context, execution.operation_id);
    if (progress.stage === "pump") return this.finish(progress, context, facts, total);
    check(progress.stage === "inspect" && progress.confirmed_steps === "0");
    if (facts.length > 0) {
      check(facts.length === 1, "INVALID_FACT");
      const observation = facts[0]?.observation;
      check(observation?.kind === "terminal" && observation.result.operation === "PMOVE", "INVALID_FACT");
      if (observation.result.result_code !== "OK") return pause(progress, execution.pause_id,
        observation.result.result_code === "UNKNOWN" ? "device_unknown" : "device_failure", true);
      throw new UvActionError("INVALID_PROGRESS");
    }
    const sources = task.snapshot.sources.filter((source) => source.source_id === task.snapshot.bindings.uv_pump && source.active);
    const source = sources[0];
    if (sources.length !== 1 || source === undefined) return pause(progress, execution.pause_id, "source_unavailable");
    const budgets = task.budgets.filter((budget) => budget.action_id === progress.action_id && budget.action_index === progress.action_index);
    const budget = budgets[0];
    if (budgets.length !== 1 || budget === undefined || budget.budget_nl !== requested.toString()
      || budget.calibration_id !== calibration.calibration_id || budget.calibration_version !== calibration.version
      || budget.used_steps !== "0" || budget.reserved_steps !== "0") return pause(progress, execution.pause_id, "precondition_failed");
    const inventories = context.inventories.filter((inventory) => inventory.value.source_id === source.source_id);
    const inventory = inventories[0];
    if (inventories.length !== 1 || inventory === undefined || inventory.value.batch_id !== source.batch_id
      || inventory.value.knowledge !== "known" || inventory.value.unresolved_effects.length !== 0) return pause(progress, execution.pause_id, "source_unavailable");
    const remaining = inventory.value.remaining, reserved = inventory.value.reserved;
    const remainingDenominator = BigInt(remaining.denominator), reservedDenominator = BigInt(reserved.denominator);
    const available = BigInt(remaining.numerator) * reservedDenominator - BigInt(reserved.numerator) * remainingDenominator;
    if (available * BigInt(calibration.reference_steps)
      < total * BigInt(calibration.reference_nl) * remainingDenominator * reservedDenominator) return pause(progress, execution.pause_id, "source_unavailable");
    const device = context.device.value, uv = device.resources.UV, capability = device.capabilities.UV;
    const profile = task.snapshot.resource_profiles.UV;
    if (device.comm_state !== "SYNCED" || device.communication_generation === null || device.mode !== "IDLE"
      || device.armed.knowledge !== "known" || !device.armed.value || device.unresolved_effects.length !== 0
      || uv.resource_version === null || uv.reference.knowledge !== "known" || uv.reference.value === "NONE"
      || uv.position.knowledge !== "known" || uv.stopped.knowledge !== "known" || !uv.stopped.value
      || capability.knowledge !== "known" || !capability.value || !profile.capabilities.motion) return pause(progress, execution.pause_id, "device_not_ready");
    const delta = total * BigInt(profile.direction), target = BigInt(uv.position.value) + delta;
    if (delta < -2_147_483_648n || delta > 2_147_483_647n || total > BigInt(profile.max_delta)
      || target < BigInt(profile.min_position) || target > BigInt(profile.max_position)
      || profile.speed_raw < profile.min_speed || profile.speed_raw > profile.max_speed || profile.speed_raw < 1
      || profile.operation_timeout_ms > 60000) return pause(progress, execution.pause_id, "precondition_failed");
    const dependencies = { device_state_version: device.device_state_version, resource_versions: { UV: uv.resource_version },
      platform_version: null, valve_version: null, liquid_path_version: null, sources: [{ source_id: source.source_id,
        batch_id: source.batch_id, source_version: source.version, inventory_id: inventory.entity_id, inventory_version: inventory.version }] };
    return { schema_version: 1, kind: "device", unit_id: execution.unit_id, operation_id: execution.operation_id,
      node_id: progress.node_id, plan_revision: task.plan_revision, dependency_versions: dependencies,
      command: { operation: "PMOVE", params: { pump: "UV", delta_steps: Number(delta), speed_raw: profile.speed_raw,
        pump_version: uv.resource_version, valve_version: 0, timeout_ms: profile.operation_timeout_ms } },
      member_effects: [{ member_index: 0, origin: "task", kind: "transfer", source_id: source.source_id, batch_id: source.batch_id,
        calibration_id: calibration.calibration_id, calibration_version: calibration.version, requested_steps: delta.toString(),
        destination: { kind: "fixed", source_id: source.source_id }, liquid_path_effect: "preserve" }],
      next_progress: { ...progress, stage: "pump", node_index: progress.node_index + 1, confirmed_steps: total.toString(), dependency_versions: dependencies },
    };
  }

  private finish(progress: UvProgress, context: ActionContext, facts: readonly SavedActionFact[], total: bigint): DoneDecision | PauseDecision {
    const execution = context.execution_identity;
    check(execution !== undefined);
    check(facts.length === 1, "INVALID_FACT");
    const fact = facts[0];
    check(fact !== undefined && fact.observation.kind === "terminal" && fact.observation.result.operation === "PMOVE", "INVALID_FACT");
    const result = fact.observation.result;
    if (result.result_code !== "OK") return pause(progress, execution.pause_id, result.result_code === "UNKNOWN" ? "device_unknown" : "device_failure", true);
    const delta = total * BigInt(context.task.value.snapshot.resource_profiles.UV.direction);
    check(result.effect === "F" && result.payload.requested_steps === Number(delta) && result.payload.sent_steps === Number(delta)
      && result.payload.board_delta === Number(delta), "INVALID_FACT");
    check(progress.confirmed_steps === total.toString());
    const next_progress = { ...progress, stage: "done" as const, completed: true as const, node_index: progress.node_index + 1 };
    return { schema_version: 1, kind: "done", next_progress, result: {
      schema_version: 1, completed_at: new Date(context.now_ms).toISOString(), progress: next_progress, evidence_ids: [fact.event_id],
    } };
  }
}
