import { describe, expect, it } from "vitest";
import { createNonVisualDecisionValidator } from "../../../contracts/src/action-decision.js";
import type { ActionCommand } from "../../src/application/actions/action-command.js";
import { ActionRegistry, ActionRegistryError } from "../../src/application/actions/action-registry.js";
import { WaitAction } from "../../src/application/actions/wait-action.js";
import { createActionContext, waitAction, waitIdentity } from "../fixtures/action-context.js";

const validate = createNonVisualDecisionValidator();

describe("显式动作注册与分派", () => {
  it("解析已注册等待实例，使用完整上下文计算等待及完成", () => {
    const registry = new ActionRegistry();
    const instance = new WaitAction();
    registry.register(instance);
    const selected: ActionCommand<"等待"> = registry.resolve("等待");
    expect(selected).toBe(instance);
    const context = createActionContext();
    const progress = selected.initialProgress(waitAction, waitIdentity, context);
    const waiting = selected.next(waitAction, progress, context);
    if (waiting.kind !== "wait" || waiting.next_progress.action !== "等待") throw new Error("等待动作必须产生等待决策。");
    expect(validate(waiting).valid).toBe(true);
    const done = selected.next(waitAction, waiting.next_progress, { ...context, now_ms: 1029 });
    expect(done.kind).toBe("done");
    expect(validate(done).valid).toBe(true);
    expect(progress.deadline_at).toBeNull();
  });

  it("同实例和同动作的新实例都不能替换原注册", () => {
    const registry = new ActionRegistry();
    const original = new WaitAction();
    registry.register(original);
    for (const duplicate of [original, new WaitAction()]) {
      expect(() => registry.register(duplicate)).toThrowError(expect.objectContaining({
        name: "ActionRegistryError", code: "DUPLICATE_ACTION", action: "等待",
      }));
      expect(registry.resolve("等待")).toBe(original);
    }
  });

  it.each(["启动", "添加", "滴加", "滴定", "清洗", "加水", "UV", "振荡"] as const)("未注册 %s 时返回明确错误", (action) => {
    const registry = new ActionRegistry();
    registry.register(new WaitAction());
    expect(() => registry.resolve(action)).toThrowError(ActionRegistryError);
    expect(() => registry.resolve(action)).toThrowError(expect.objectContaining({ code: "UNREGISTERED_ACTION", action }));
  });

  it("原型方法不能被解析成注册动作", () => {
    const registry = new ActionRegistry();
    expect(() => Reflect.apply(registry.resolve, registry, ["toString"]))
      .toThrowError(expect.objectContaining({ code: "UNREGISTERED_ACTION", action: "toString" }));
  });
});
