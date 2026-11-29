import type { LiquidPath, TransferTarget } from "../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType, type Plan } from "../../../contracts/src/plan.js";
import type { SimulationDevice } from "../../../contracts/src/simulation-device.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { SimulationTask } from "../../../contracts/src/simulation-task.js";

export function waterSourceId({ actions, bindings }: SimulationSnapshot): string {
  return actions.water_uses_cleaning ? bindings.syringe_clean : bindings.valve_water;
}

export function waterValve({ actions }: SimulationSnapshot) {
  if (!actions.water_uses_cleaning) return actions.transfer_valve;
  const { intake_us, dispense_us, valve_settle_ms } = actions.standalone_clean;
  return { intake_us, dispense_us, settle_ms: valve_settle_ms };
}

type TargetPosition = Omit<TransferTarget, "liquid_path_version">;

function transferTarget(snapshot: SimulationSnapshot, tube_id: number): TargetPosition {
  const { layout_id, version: layout_version } = snapshot.layout;
  return { layout_id, layout_version, tube_id };
}

export function completedTransferTarget({ snapshot, plan, action_index }: Pick<SimulationTask, "snapshot" | "plan" | "action_index">,
  liquid_path_version: number) {
  const action = plan.move_list[action_index];
  return snapshot.actions.water_uses_cleaning && action && "target_tube" in action
    ? { target: { ...transferTarget(snapshot, action.target_tube), liquid_path_version } } : {};
}

function lastProvenAction(device: SimulationDevice | undefined): LiquidPath["last_completed_action"] {
  if (!device || device.unresolved_effects.length) return null;
  const path = device.liquid_path, last = path.last_completed_action;
  if (path.knowledge !== StateCertainty.Known || path.invalidated_by !== null || !last || !path.evidence_ids.includes(last.event_id)) return null;
  return "target" in last && last.target.liquid_path_version !== path.version ? null : last;
}

function sameTarget(previous: TargetPosition | undefined, snapshot: SimulationSnapshot, tube: number) {
  return previous?.tube_id === tube && previous.layout_version === snapshot.layout.version && previous.layout_id === snapshot.layout.layout_id;
}

export function planWaterPreClean(plan: Plan, snapshot: SimulationSnapshot, device: SimulationDevice | undefined): Plan {
  if (!snapshot.actions.water_uses_cleaning || !plan.move_list.some(action => action.action === ActionType.Water)) return plan;
  const cycles = snapshot.actions.pre_clean.cycles, move_list: Plan["move_list"] = [];
  const last = lastProvenAction(device);
  let previousTarget: TargetPosition | undefined = last && "target" in last ? last.target : undefined, cleanCycles = 0;
  for (const action of plan.move_list) {
    if (action.action === ActionType.Water && !sameTarget(previousTarget, snapshot, action.target_tube) && cleanCycles < cycles) {
      move_list.push({ action: ActionType.Clean, cycles });
    }
    move_list.push(action);
    if ("target_tube" in action) {
      previousTarget = transferTarget(snapshot, action.target_tube);
      cleanCycles = 0;
    } else if (action.action === ActionType.Clean) {
      previousTarget = undefined;
      cleanCycles = action.cycles;
    }
  }
  return { ...plan, move_list };
}

export function waterPreCleanSatisfied({ snapshot, plan, action_index, action_ids }: SimulationTask, device: SimulationDevice): boolean {
  if (!snapshot.actions.water_uses_cleaning) return true;
  const action = plan.move_list[action_index], last = lastProvenAction(device);
  if (action?.action !== ActionType.Water || !last) return false;
  if ("target" in last && sameTarget(last.target, snapshot, action.target_tube)) return true;
  const previous = plan.move_list.slice(0, action_index).findLastIndex(item => "target_tube" in item || item.action === ActionType.Clean);
  const clean = plan.move_list[previous];
  return last.action === ActionType.Clean && last.action_id === action_ids[previous] && clean?.action === ActionType.Clean
    && clean.cycles >= snapshot.actions.pre_clean.cycles;
}
