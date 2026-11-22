import { ActionType, getActionTypeLabel } from "../../../../../contracts/src/plan.js";
import type { ActionName } from "../../../../../contracts/src/plan.js";
import type { ActionCommand } from "../core/index.js";
import { UvAction } from "../uv/index.js";
import { WaitAction } from "../basic/index.js";

export enum ActionRegistryErrorCode {
  UnregisteredAction = "UNREGISTERED_ACTION",
}
export type SupportedAction = ActionType.Wait | ActionType.Uv;
export type SupportedActionMap = { readonly [A in SupportedAction]: ActionCommand<A> };
type ActionMap = { readonly [A in ActionName]?: ActionCommand<A> };
const defaults = Object.freeze({
  [ActionType.Wait]: new WaitAction(), [ActionType.Uv]: new UvAction(),
} satisfies SupportedActionMap);

export class ActionRegistryError extends Error {
  constructor(readonly code: ActionRegistryErrorCode, readonly action: ActionName) {
    super(`动作 ${getActionTypeLabel(action)} 尚未实现。`);
    this.name = "ActionRegistryError";
  }
}

export class ActionDecisionRegistry {
  private readonly commands: ActionMap;

  constructor(commands: SupportedActionMap = defaults) { this.commands = Object.freeze({ ...commands }); }

  resolve<A extends ActionName>(action: A): ActionCommand<A> {
    const command = Object.hasOwn(this.commands, action) ? this.commands[action] : undefined;
    if (command === undefined) throw new ActionRegistryError(ActionRegistryErrorCode.UnregisteredAction, action);
    return command;
  }
}
