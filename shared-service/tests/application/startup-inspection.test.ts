import { DeviceMode } from "../../../contracts/src/simulation.js";
import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { StartupStage } from "../../../contracts/src/action-progress.js";
import { CommunicationState } from "../../../contracts/src/device-results.js";
import { DeviceResource, type ReferenceResource } from "../../../contracts/src/device.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType, type Action } from "../../../contracts/src/plan.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import {
  initialStartupProgress, StartupInspectionContext, StartupInspectionError, StartupInspectionErrorCode,
  type StartupInspectionInput, inspectStartup, StartupInspectionDecisionKind,
} from "../../src/application/actions/basic/index.js";
import { fillPlanDefaults } from "../../src/domain/fixed-plan.js";
import { startupRequiredResources } from "../../src/domain/startup-resources.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createStartupInspectionInput, startupKnown, startupNodeId, startupResources } from "../fixtures/startup-inspection.js";

const xyzSyringe: ReferenceResource[] = [DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe];
const cleanResources: ReferenceResource[] = [...xyzSyringe, DeviceResource.Water];
const transfer = { source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.0025, target_tube: 0 };
const titrate = { ...transfer, vision_project_id: fixtureId(850), vision_project_version: 1 };
const readyCases: [Action, ReferenceResource[]][] = [
  [{ action: ActionType.Uv, volume_ml: 0.00875 }, [DeviceResource.Uv]],
  [{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }, xyzSyringe],
  [{ action: ActionType.Clean, cycles: 1 }, cleanResources],
];
function resources(following: readonly Action[]) {
  return startupRequiredResources(fillPlanDefaults({ move_list: [{ action: ActionType.Start }, ...following] }));
}
function definitionOf(input: StartupInspectionInput) {
  const definition = ValidatedTaskDefinition.create(input.task);
  if (!definition) throw new Error("Fixed startup task required.");
  return definition;
}
function ready(input: StartupInspectionInput, fixed?: ValidatedTaskDefinition) {
  const result = inspectStartup(input, fixed);
  expect(result.kind).toBe(StartupInspectionDecisionKind.Ready);
  if (result.kind !== StartupInspectionDecisionKind.Ready) throw new Error("Ready required.");
  return result;
}
function withDevice(input: StartupInspectionInput, value: StartupInspectionInput["device"]["value"]): StartupInspectionInput {
  return { ...input, device: { ...input.device, value } };
}
function expectInvalid(input: StartupInspectionInput, fixed?: ValidatedTaskDefinition) {
  expect(() => inspectStartup(input, fixed)).toThrow(StartupInspectionError);
  expect(() => inspectStartup(input, fixed)).toThrowError(expect.objectContaining({ code: StartupInspectionErrorCode.InvalidInput }));
}

describe("启动资源规划与就绪复用检查", () => {
  it("完整静态表覆盖9类动作及零次、正次数后置清洗", () => {
    const cases: readonly (readonly [Action, readonly ReferenceResource[]])[] = [
      [{ action: ActionType.Start }, []],
      [{ action: ActionType.Wait, seconds: 1 }, []],
      [{ action: ActionType.Uv, volume_ml: 0.00875 }, [DeviceResource.Uv]],
      [{ action: ActionType.Shake, cycles: 1 }, [DeviceResource.Rack]],
      [{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }, xyzSyringe],
      [{ action: ActionType.Add, ...transfer, post_clean_count: 0 }, cleanResources],
      [{ action: ActionType.Add, ...transfer, post_clean_count: 2 }, cleanResources],
      [{ action: ActionType.Dropwise, ...transfer, post_clean_count: 0 }, xyzSyringe],
      [{ action: ActionType.Dropwise, ...transfer, post_clean_count: 2 }, cleanResources],
      [{ action: ActionType.Titrate, ...titrate, post_clean_count: 0 }, [...xyzSyringe, DeviceResource.Camera]],
      [{ action: ActionType.Titrate, ...titrate, post_clean_count: 2 }, [...cleanResources, DeviceResource.Camera]],
      [{ action: ActionType.Clean, cycles: 1 }, cleanResources],
    ];
    for (const [action, expected] of cases) expect(resources([action])).toEqual(expected);
    expect(startupRequiredResources(fillPlanDefaults({ move_list: [{ action: ActionType.Uv, volume_ml: 1 },
      { action: ActionType.Wait, seconds: 1 }] }))).toEqual([]);
  });

  it("混合后续动作按固定顺序去重且不改变固定计划", () => {
    const plan = fillPlanDefaults({ move_list: [{ action: ActionType.Start }, { action: ActionType.Shake, cycles: 1 },
      { action: ActionType.Titrate, ...titrate, post_clean_count: 2 }, { action: ActionType.Uv, volume_ml: 1 },
      { action: ActionType.Clean, cycles: 1 }, { action: ActionType.Uv, volume_ml: 2 }] });
    const before = structuredClone(plan);
    expect(startupRequiredResources(plan)).toEqual(startupResources);
    expect(startupRequiredResources(plan, undefined, undefined, DeviceMode.PicoField)).toEqual(startupResources.filter(r => r !== DeviceResource.Camera));
    expect(plan).toEqual(before);
  });

  it.each(readyCases)("复用 %j 的正常参考，保留设备与预算", (action, expected) => {
    const input = createStartupInspectionInput([action]), before = structuredClone(input), fixed = definitionOf(input);
    const initial = initialStartupProgress(fixed, startupNodeId);
    expect(initial).toEqual(input.task.value.progress);
    expect(initial).toMatchObject({ action: ActionType.Start, action_id: fixed.action_ids[0], action_index: 0,
      node_id: startupNodeId, stage: StartupStage.Inspect, completed: false, node_index: 0, resource_index: 0, board_index: 0,
      pending_unit_id: null, dependency_versions: { device_state_version: null, resource_versions: {},
        platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } });
    const checked = StartupInspectionContext.create(input, fixed), result = ready(checked, fixed);
    const boardCount = new Set(expected.map(resource => fixed.snapshot.resource_profiles[resource].board)).size;
    expect(result.next_progress).toEqual({ ...initial, stage: StartupStage.Done, completed: true, node_index: 1,
      required_resources: expected, resource_index: expected.length, board_index: boardCount,
      dependency_versions: { device_state_version: input.device.value.device_state_version,
        resource_versions: Object.fromEntries(expected.map(resource => [resource, input.device.value.resources[resource].resource_version])),
        platform_version: expected.includes(DeviceResource.X) ? input.device.value.platform_version : null,
        valve_version: null, liquid_path_version: null, sources: [] } });
    expect(input).toEqual(before);
    expect(checked.device).toEqual(before.device);
    expect(checked.task.value.budgets).toEqual(before.task.value.budgets);
    if (action.action === ActionType.Water) expect(checked.task.value.budgets).toHaveLength(1);
    expect(checked.device.value.resources.UV.stopped.knowledge).toBe(StateCertainty.Unknown);
    expect(checked.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
  });

  it("同一上下文捕获隔离输入修改，返回进度也与捕获隔离", () => {
    const input = createStartupInspectionInput(), fixed = definitionOf(input), checked = StartupInspectionContext.create(input, fixed);
    const before = structuredClone({ task: checked.task, device: checked.device, now_ms: checked.now_ms });
    Reflect.set(input.task.value, "progress", null);
    Reflect.set(input.device.value, "unresolved_effects", [fixtureId(860)]);
    Reflect.set(input.device.value.resources.UV, "resource_version", 99);
    Reflect.set(input, "now_ms", 0);
    expect({ task: checked.task, device: checked.device, now_ms: checked.now_ms }).toEqual(before);
    expect(Object.isFrozen(checked.device.value.resources.UV.reference)).toBe(true);
    const result = ready(checked, fixed), expected = structuredClone(result);
    expect(result.next_progress).not.toBe(checked.progress);
    expect(result.next_progress.required_resources).not.toBe(checked.progress.required_resources);
    Reflect.set(result.next_progress.required_resources, "0", DeviceResource.Rack);
    Reflect.set(result.next_progress.dependency_versions.resource_versions, DeviceResource.Uv, 99);
    expect(checked.progress).toEqual(before.task.value.progress);
    expect(ready(checked, fixed)).toEqual(expected);
  });

  it("已知非空液路保持原值，不触发清洗或清零", () => {
    const input = createStartupInspectionInput([{ action: ActionType.Clean, cycles: 1 }]), path = input.device.value.liquid_path;
    const changed = withDevice(input, { ...input.device.value, liquid_path: { ...path, knowledge: StateCertainty.Known,
      syringe_contents: startupKnown({ volume_nl: { numerator: "123", denominator: "1" }, source_id: fixtureId(41), batch_id: fixtureId(51) }),
      valve: { valve_version: 8, output_us: startupKnown(1500) } } });
    const before = structuredClone(changed), checked = StartupInspectionContext.create(changed);
    ready(checked, checked.definition);
    expect(changed).toEqual(before);
    expect(checked.device.value.liquid_path).toEqual(before.device.value.liquid_path);
  });

  it("缺少参考、资源版本、实时能力或同步与运动许可时普通暂停，保留Inspect", () => {
    const input = createStartupInspectionInput([{ action: ActionType.Clean, cycles: 1 }]), device = input.device.value;
    const unknown = createActionContext().device.value.resources.X.reference;
    const devices: StartupInspectionInput["device"]["value"][] = [
      { ...device, resources: { ...device.resources, X: { ...device.resources.X, reference: unknown } } },
      { ...device, resources: { ...device.resources, WATER: { ...device.resources.WATER, resource_version: null } } },
      { ...device, capabilities: { ...device.capabilities, WATER: startupKnown(false) } },
      { ...device, capabilities: { ...device.capabilities, PLATFORM: startupKnown(false) } },
      { ...device, capabilities: { ...device.capabilities, VALVE: startupKnown(false) } },
      { ...device, capabilities: { ...device.capabilities, PAR_SYRINGE_WATER: startupKnown(false) } },
      { ...device, comm_state: CommunicationState.Unsynced },
      { ...device, armed: startupKnown(false) },
    ];
    for (const value of devices) {
      const changed = withDevice(input, value), before = structuredClone(changed);
      expect(inspectStartup(changed)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceNotReady,
        locked: false, next_progress: changed.task.value.progress });
      expect(changed).toEqual(before);
    }
  });

  it("设备未决影响优先返回锁定暂停", () => {
    const input = createStartupInspectionInput(), changed = withDevice(input, { ...input.device.value,
      comm_state: CommunicationState.Unsynced, unresolved_effects: [fixtureId(861)] }), before = structuredClone(changed);
    expect(inspectStartup(changed)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown,
      locked: true, next_progress: changed.task.value.progress });
    expect(changed).toEqual(before);
  });

  it("非Start、篡改规范初始进度和错误时间拒绝进入上下文", () => {
    const nonStart = createActionContext(), nonStartDefinition = definitionOf(nonStart);
    expect(() => initialStartupProgress(nonStartDefinition, startupNodeId)).toThrow(StartupInspectionError);
    expectInvalid(nonStart);
    const input = createStartupInspectionInput(), progress = input.task.value.progress;
    if (progress?.action !== ActionType.Start) throw new Error("Startup progress required.");
    expectInvalid({ ...input, task: { ...input.task, value: { ...input.task.value, progress: { ...progress, node_index: 1 } } } });
    expectInvalid({ ...input, now_ms: input.now_ms - 1 });
    expectInvalid({ ...input, now_ms: input.now_ms + 0.5 });
  });

  it("固定定义不匹配和非零预算预留拒绝进入上下文", () => {
    const input = createStartupInspectionInput([{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }]);
    const fixed = definitionOf(input), value = input.task.value;
    expectInvalid({ ...input, task: { ...input.task, value: { ...value,
      snapshot: { ...value.snapshot, config_version: value.snapshot.config_version + 1 } } } }, fixed);
    expectInvalid({ ...input, task: { ...input.task, value: { ...value,
      budgets: value.budgets.map(budget => ({ ...budget, reserved_steps: "1" })) } } });
  });
});
