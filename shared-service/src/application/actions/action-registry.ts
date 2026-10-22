import type { ActionName } from "../../../../contracts/src/plan.js";
import type { ActionCommand } from "./action-command.js";

type ActionMap = { [A in ActionName]?: ActionCommand<A> };
type RegisteredAction = Exclude<ActionMap[ActionName], undefined>;

export class ActionRegistryError extends Error {
  constructor(readonly code: "DUPLICATE_ACTION" | "UNREGISTERED_ACTION", readonly action: ActionName) {
    super(code === "DUPLICATE_ACTION" ? `动作 ${action} 已注册。` : `动作 ${action} 尚未注册。`);
    this.name = "ActionRegistryError";
  }
}

export class ActionRegistry {
  private readonly commands: ActionMap = {};

  register(command: RegisteredAction): void {
    if (this.commands[command.action] !== undefined) throw new ActionRegistryError("DUPLICATE_ACTION", command.action);
    switch (command.action) {
      case "启动": this.commands.启动 = command; break;
      case "添加": this.commands.添加 = command; break;
      case "滴加": this.commands.滴加 = command; break;
      case "滴定": this.commands.滴定 = command; break;
      case "清洗": this.commands.清洗 = command; break;
      case "加水": this.commands.加水 = command; break;
      case "UV": this.commands.UV = command; break;
      case "振荡": this.commands.振荡 = command; break;
      case "等待": this.commands.等待 = command; break;
    }
  }

  resolve<A extends ActionName>(action: A): ActionCommand<A> {
    const command = Object.hasOwn(this.commands, action) ? this.commands[action] : undefined;
    if (command === undefined) throw new ActionRegistryError("UNREGISTERED_ACTION", action);
    return command;
  }
}
