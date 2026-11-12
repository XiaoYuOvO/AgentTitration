import { createHash } from "node:crypto";
import type { CleanActionProgress } from "../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { createWaterPositionContext } from "./water-position.js";

export function createStandaloneCleanPositionContext(stage = CleanStage.Inspect): ActionContext {
  const base = createWaterPositionContext(stage === CleanStage.Waste || stage === CleanStage.Lower ? TransferStage.Move : TransferStage.Lift);
  const path = base.device.value.liquid_path, { content_hash: _hash, ...snapshot } = base.task.value.snapshot;
  if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
  const device: ActionContext["device"] = { ...base.device, value: { ...base.device.value, liquid_path: { ...path,
    syringe_contents: { ...path.syringe_contents, value: { volume_nl: { numerator: "0", denominator: "7" }, source_id: null, batch_id: null } } } } };
  const waste_id = fixtureId(330), progress: CleanActionProgress = { schema_version: 1, action: ActionType.Clean,
    action_id: base.task.value.action_ids[0]!, action_index: 0, node_id: fixtureId(331), node_index: 0, pending_unit_id: null,
    completed: false, stage, strategy: CleanStrategy.Standalone, cycle_index: 0, cycle_count: 2, waste_id, deadline_at: null,
    dependency_versions: intakeDependencyVersions(device, []) };
  const content = { ...snapshot, actions: { ...snapshot.actions, standalone_clean: { ...snapshot.actions.standalone_clean, waste_id } },
    layout: { ...snapshot.layout, waste_positions: [...snapshot.layout.waste_positions, { waste_id, x: 7.3, y: 0.2, depth_z: 1 }] } };
  return { ...base, device, task: { ...base.task, value: { ...base.task.value,
    plan: { move_list: [{ action: ActionType.Clean, cycles: 2 }], initial_volumes_ml: {} }, progress, budgets: [],
    snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
}
