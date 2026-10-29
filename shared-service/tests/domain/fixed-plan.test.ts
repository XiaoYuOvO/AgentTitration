import { ActionType } from "../../../contracts/src/plan.js";
import { describe, expect, it } from "vitest";
import type { Plan } from "../../../contracts/src/plan.js";
import { FixedPlanSchema } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { fillPlanDefaults } from "../../src/domain/fixed-plan.js";

const validate = createValidator(FixedPlanSchema);
const volumeCases: NonNullable<Plan["initial_volumes_ml"]>[] = [{}, { "0": 0 }, { "0": 0, "12": 0.000001 }];
function transfers(postClean?: number): Plan {
  const fields = { source: { x: 1, y: 2, depth_z: 1.000001 }, volume_ml: 0.5, target_tube: 0,
    ...(postClean === undefined ? {} : { post_clean_count: postClean }) };
  return { move_list: [
    { action: ActionType.Add, ...fields }, { action: ActionType.Dropwise, ...fields },
    { action: ActionType.Titrate, ...fields, vision_project_id: "00000000-0000-4000-8000-000000000001", vision_project_version: 2 },
  ] };
}
function plan(): Plan {
  return { move_list: [
    { action: ActionType.Start }, ...transfers().move_list, { action: ActionType.Clean, cycles: 2 },
    { action: ActionType.Water, volume_ml: 0.2, target_tube: 0 }, { action: ActionType.Uv, volume_ml: 0.3 },
    { action: ActionType.Shake, cycles: 3 }, { action: ActionType.Wait, seconds: 0.001 },
  ], initial_volumes_ml: { "0": 0, "2": 0.5 } };
}
function objects(value: object): object[] {
  return [value, ...Object.values(value).flatMap((child: unknown) =>
    child !== null && typeof child === "object" ? objects(child) : [])];
}

describe("固定计划缺省与输入隔离", () => {
  it("保留 9 类动作的全部字段，仅填入规定缺省", () => {
    const input = plan();
    const fixed = fillPlanDefaults(input);
    expect(fixed.move_list.map((action) => action.action)).toEqual(["start", "add", "dropwise", "titrate", "clean", "water", "uv", "shake", "wait"]);
    for (const [index, original] of input.move_list.entries()) {
      expect(fixed.move_list[index]).toEqual(
        original.action === ActionType.Add || original.action === ActionType.Dropwise || original.action === ActionType.Titrate
          ? { ...original, post_clean_count: 0 } : original,
      );
    }
    expect(fixed.initial_volumes_ml).toEqual({ "0": 0, "2": 0.5 });
    expect(validate(fixed).valid).toBe(true);
  });

  it.each([undefined, 0, 3])("三类取液动作保留显式次数或填入缺省：%s", (count) => {
    const fixed = fillPlanDefaults(transfers(count));
    expect(fixed.move_list.map((action) => "post_clean_count" in action ? action.post_clean_count : null))
      .toEqual([count ?? 0, count ?? 0, count ?? 0]);
    expect(fixed.initial_volumes_ml).toEqual({});
    expect(validate(fixed).valid).toBe(true);
  });

  it.each(volumeCases)("复制显式初始液量 %j", (initial_volumes_ml) => {
    const fixed = fillPlanDefaults({ ...transfers(), initial_volumes_ml });
    expect(fixed.initial_volumes_ml).toEqual(initial_volumes_ml);
    expect(fixed.initial_volumes_ml).not.toBe(initial_volumes_ml);
    expect(validate(fixed).valid).toBe(true);
  });

  it.each([true, false])("接受深冻结输入（含初始量=%s），全部引用隔离", (declared) => {
    const input = declared ? plan() : transfers();
    const before = structuredClone(input);
    const inputs = objects(input);
    inputs.forEach(Object.freeze);
    const fixed = fillPlanDefaults(input);
    const outputs = new Set(objects(fixed));
    expect(inputs.every((object) => !outputs.has(object))).toBe(true);
    expect(input).toEqual(before);
    expect(validate(fixed).valid).toBe(true);
  });

  it("修改原始来源、数组和液量对象不影响结果", () => {
    const input = { ...plan(), initial_volumes_ml: { "0": 0 } };
    const fixed = fillPlanDefaults(input);
    const before = structuredClone(fixed);
    const add = input.move_list.find((action) => action.action === ActionType.Add);
    if (add?.action !== ActionType.Add) throw new Error("测试计划缺少添加动作。");
    add.source.x = 9;
    add.post_clean_count = 5;
    input.move_list.push({ action: ActionType.Wait, seconds: 2 });
    input.initial_volumes_ml["0"] = 1;
    expect(fixed).toEqual(before);
    expect(validate(fixed).valid).toBe(true);
  });
});
