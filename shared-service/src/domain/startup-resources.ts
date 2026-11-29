import { DeviceMode } from "../../../contracts/src/simulation.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import type { ReferenceResource } from "../../../contracts/src/device.js";
import { StandaloneCleanRoute } from "../../../contracts/src/simulation-snapshot.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { FixedPlan } from "../../../contracts/src/simulation-task.js";

type FixedAction<A extends ActionType> = Extract<FixedPlan["move_list"][number], { action: A }>;
const liquid = Object.freeze([DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe] as const);
const clean: readonly ReferenceResource[] = Object.freeze([...liquid, DeviceResource.Water]);
const order: readonly ReferenceResource[] = Object.freeze([...clean, DeviceResource.Uv, DeviceResource.Camera, DeviceResource.Rack]);
abstract class StartupResources<A extends ActionType> {
  abstract required(action: FixedAction<A>): readonly ReferenceResource[];
}
class StartResources extends StartupResources<ActionType.Start> {
  override required(): readonly ReferenceResource[] { return []; }
}
class WaitResources extends StartupResources<ActionType.Wait> {
  override required(): readonly ReferenceResource[] { return []; }
}
class UvResources extends StartupResources<ActionType.Uv> {
  override required(): readonly ReferenceResource[] { return [DeviceResource.Uv]; }
}
class ShakeResources extends StartupResources<ActionType.Shake> {
  override required(): readonly ReferenceResource[] { return [DeviceResource.Rack]; }
}
class WaterResources extends StartupResources<ActionType.Water> {
  override required(): readonly ReferenceResource[] { return liquid; }
}
class AddResources extends StartupResources<ActionType.Add> {
  override required(): readonly ReferenceResource[] { return clean; }
}
class DropwiseResources extends StartupResources<ActionType.Dropwise> {
  override required(action: FixedAction<ActionType.Dropwise>): readonly ReferenceResource[] { return action.post_clean_count > 0 ? clean : liquid; }
}
class TitrateResources extends StartupResources<ActionType.Titrate> {
  override required(action: FixedAction<ActionType.Titrate>): readonly ReferenceResource[] {
    return [...(action.post_clean_count > 0 ? clean : liquid), DeviceResource.Camera];
  }
}
class CleanResources extends StartupResources<ActionType.Clean> {
  override required(): readonly ReferenceResource[] { return clean; }
}
const policies: { readonly [A in ActionType]: StartupResources<A> } = Object.freeze({
  [ActionType.Start]: new StartResources(), [ActionType.Wait]: new WaitResources(), [ActionType.Uv]: new UvResources(),
  [ActionType.Shake]: new ShakeResources(), [ActionType.Water]: new WaterResources(), [ActionType.Add]: new AddResources(),
  [ActionType.Dropwise]: new DropwiseResources(), [ActionType.Titrate]: new TitrateResources(), [ActionType.Clean]: new CleanResources(),
});
function required<A extends ActionType>(kind: A, action: FixedAction<A>): readonly ReferenceResource[] { return policies[kind].required(action); }
export function startupRequiredResources(plan: FixedPlan, route?: StandaloneCleanRoute, attached?: StandaloneCleanRoute, mode?: DeviceMode,
  waterPreClean?: boolean): readonly ReferenceResource[] {
  return requiredActionResources(plan.move_list.slice(1), route, attached, mode, waterPreClean);
}
export function requiredActionResources(actions: FixedPlan["move_list"], route?: StandaloneCleanRoute, attached?: StandaloneCleanRoute, mode?: DeviceMode,
  waterPreClean?: boolean): readonly ReferenceResource[] {
  const resources = new Set(actions.flatMap(action => required(action.action, action).filter(resource =>
    resource !== DeviceResource.Water || (action.action === ActionType.Clean ? route : attached) !== StandaloneCleanRoute.SyringeOnly)));
  if (waterPreClean && attached !== StandaloneCleanRoute.SyringeOnly && actions.some(action => action.action === ActionType.Water))
    resources.add(DeviceResource.Water);
  if (mode === DeviceMode.PicoField) resources.delete(DeviceResource.Camera);
  return Object.freeze(order.filter(resource => resources.has(resource)));
}
