import { createHash } from "node:crypto";
import { ShakeStage } from "../../../contracts/src/action-progress.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { createWaterPositionContext } from "./water-position.js";

export function createShakePositionContext(direction = AxisDirection.Positive) {
  const base = createWaterPositionContext(), { content_hash: _hash, ...content } = base.task.value.snapshot;
  const next = { ...content, actions: { ...content.actions, shake: { ...content.actions.shake, dwell_ms: 25 } },
    resource_profiles: { ...content.resource_profiles, RACK: { ...content.resource_profiles.RACK, direction } } };
  const axis = base.device.value.resources.Z;
  if (axis.position.knowledge !== PhysicalKnowledge.Known || axis.board_position.knowledge !== PhysicalKnowledge.Known) throw new Error("Known fixture required.");
  return { ...base, task: { ...base.task, value: { ...base.task.value, budgets: [],
    plan: { move_list: [{ action: ActionType.Shake, cycles: 2 }], initial_volumes_ml: {} },
    snapshot: { ...next, content_hash: createHash("sha256").update(canonicalJson(next)).digest("hex") },
    progress: { schema_version: 1, action: ActionType.Shake, action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202), node_index: 0,
      completed: false, stage: ShakeStage.Inspect, pending_unit_id: null, cycle_index: 0, cycle_count: 2, deadline_at: null, origin_steps: null,
      dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } } } },
    device: { ...base.device, value: { ...base.device.value, capabilities: { ...base.device.value.capabilities, RACK: base.device.value.capabilities.Z },
      resources: { ...base.device.value.resources, RACK: { ...axis, position: { ...axis.position, value: 200 }, board_position: { ...axis.board_position, value: 200 } } } } } } as const;
}
