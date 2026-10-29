import { ActionType } from "../../../contracts/src/plan.js";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { describe, expect, it } from "vitest";
import { createNonVisualDecisionValidator } from "../../../contracts/src/action-decision.js";
import type { ActionCommand } from "../../src/application/actions/action-command.js";
import { ActionRegistry, ActionRegistryError } from "../../src/application/actions/action-registry.js";
import { UvAction } from "../../src/application/actions/uv-action.js";
import { WaitAction } from "../../src/application/actions/wait-action.js";
import { createActionContext, waitAction, waitIdentity } from "../fixtures/action-context.js";

const validate = createNonVisualDecisionValidator();

describe("静态动作装配与分派", () => {
  it("解析装配的等待实例，使用完整上下文计算等待及完成", () => {
    const instance = new WaitAction();
    const registry = new ActionRegistry({ [ActionType.Wait]: instance, [ActionType.Uv]: new UvAction() });
    const selected: ActionCommand<ActionType.Wait> = registry.resolve(ActionType.Wait);
    expect(selected).toBe(instance);
    const context = createActionContext();
    const progress = selected.initialProgress(waitAction, waitIdentity, context);
    const waiting = selected.next(waitAction, progress, context);
    if (waiting.kind !== ActionDecisionKind.Wait || waiting.next_progress.action !== ActionType.Wait) throw new Error("等待动作必须产生等待决策。");
    expect(validate(waiting).valid).toBe(true);
    const done = selected.next(waitAction, waiting.next_progress, { ...context, now_ms: 1029 });
    expect(done.kind).toBe("done");
    expect(validate(done).valid).toBe(true);
    expect(progress.deadline_at).toBeNull();
  });

  it("装配后修改输入表不会替换已装配实例", () => {
    const original = new WaitAction();
    const commands = { [ActionType.Wait]: original, [ActionType.Uv]: new UvAction() };
    const registry = new ActionRegistry(commands);
    commands[ActionType.Wait] = new WaitAction();
    expect(registry.resolve(ActionType.Wait)).toBe(original);
    expect(new ActionRegistry().resolve(ActionType.Uv)).toBeInstanceOf(UvAction);
  });

  it.each([ActionType.Start, ActionType.Add, ActionType.Dropwise, ActionType.Titrate, ActionType.Clean, ActionType.Water, ActionType.Shake])("未实现 %s 时返回明确错误", (action) => {
    const registry = new ActionRegistry();
    expect(() => registry.resolve(action)).toThrowError(ActionRegistryError);
    expect(() => registry.resolve(action)).toThrowError(expect.objectContaining({ code: "UNREGISTERED_ACTION", action }));
  });

  it("原型方法不能被解析成动作", () => {
    const registry = new ActionRegistry();
    expect(() => Reflect.apply(registry.resolve, registry, ["toString"]))
      .toThrowError(expect.objectContaining({ code: "UNREGISTERED_ACTION", action: "toString" }));
  });
});
