import { ActionType, ResiduePolicy } from "../../../contracts/src/plan.js";
import type { Action, Plan } from "../../../contracts/src/plan.js";
import type { DeepReadonly } from "../../../contracts/src/common.js";
import type { FixedPlan as NormalizedPlan } from "../../../contracts/src/simulation-task.js";

type ActionMap = { readonly [A in ActionType]: DeepReadonly<Extract<Action, { action: A }>> };
type FixedActionMap = { readonly [A in ActionType]: Extract<NormalizedPlan["move_list"][number], { action: A }> };

abstract class ActionDefaults<A extends ActionType> {
  abstract fill(action: ActionMap[A]): FixedActionMap[A];
}
function sourceDefaults<T extends { source: ActionMap[ActionType.Add]["source"]; post_clean_count?: number }>(action: T) {
  return { ...action, source: { ...action.source }, post_clean_count: action.post_clean_count ?? 0 };
}
class StartDefaults extends ActionDefaults<ActionType.Start> {
  override fill(action: ActionMap[ActionType.Start]): FixedActionMap[ActionType.Start] { return { ...action }; }
}
class AddDefaults extends ActionDefaults<ActionType.Add> {
  override fill(action: ActionMap[ActionType.Add]): FixedActionMap[ActionType.Add] { return sourceDefaults(action); }
}
class DropwiseDefaults extends ActionDefaults<ActionType.Dropwise> {
  override fill(action: ActionMap[ActionType.Dropwise]): FixedActionMap[ActionType.Dropwise] { return sourceDefaults(action); }
}
class TitrationDefaults extends ActionDefaults<ActionType.Titrate> {
  override fill(action: ActionMap[ActionType.Titrate]): FixedActionMap[ActionType.Titrate] { return { ...sourceDefaults(action), residue_policy: action.residue_policy ?? ResiduePolicy.DiscardToWaste }; }
}
class CleanDefaults extends ActionDefaults<ActionType.Clean> {
  override fill(action: ActionMap[ActionType.Clean]): FixedActionMap[ActionType.Clean] { return { ...action }; }
}
class WaterDefaults extends ActionDefaults<ActionType.Water> {
  override fill(action: ActionMap[ActionType.Water]): FixedActionMap[ActionType.Water] { return { ...action }; }
}
class UvDefaults extends ActionDefaults<ActionType.Uv> {
  override fill(action: ActionMap[ActionType.Uv]): FixedActionMap[ActionType.Uv] { return { ...action }; }
}
class ShakeDefaults extends ActionDefaults<ActionType.Shake> {
  override fill(action: ActionMap[ActionType.Shake]): FixedActionMap[ActionType.Shake] { return { ...action }; }
}
class WaitDefaults extends ActionDefaults<ActionType.Wait> {
  override fill(action: ActionMap[ActionType.Wait]): FixedActionMap[ActionType.Wait] { return { ...action }; }
}
const defaults: { readonly [A in ActionType]: ActionDefaults<A> } = Object.freeze({
  [ActionType.Start]: new StartDefaults(), [ActionType.Add]: new AddDefaults(), [ActionType.Dropwise]: new DropwiseDefaults(),
  [ActionType.Titrate]: new TitrationDefaults(), [ActionType.Clean]: new CleanDefaults(), [ActionType.Water]: new WaterDefaults(),
  [ActionType.Uv]: new UvDefaults(), [ActionType.Shake]: new ShakeDefaults(), [ActionType.Wait]: new WaitDefaults(),
});
function fillAction<A extends ActionType>(kind: A, action: ActionMap[A]): FixedActionMap[A] { return defaults[kind].fill(action); }

export function fillPlanDefaults(plan: DeepReadonly<Plan>): NormalizedPlan {
  return { move_list: plan.move_list.map((action) => fillAction(action.action, action)), initial_volumes_ml: { ...(plan.initial_volumes_ml ?? {}) } };
}
