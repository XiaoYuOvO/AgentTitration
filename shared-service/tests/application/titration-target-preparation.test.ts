import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { ReferenceKind } from "../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/transfer/index.js";
import { TitrationIntakeErrorCode as Code } from "../../src/application/tasks/titration/titration-intake-context.js";
import { TitrationTargetContext } from "../../src/application/tasks/titration/titration-target-context.js";
import { prepareTitrationTarget } from "../../src/application/tasks/titration/titration-target-preparation.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createTitrationDirectTargetInput as direct, createTitrationTargetInput as intake } from "../fixtures/titration-target.js";

type Input = Parameters<typeof prepareTitrationTarget>[0];
const node = fixtureId(6900);
function parent(input: Pick<Input, "task">) {
  const value = input.task.value.progress;
  if (value?.action !== ActionType.Titrate || value.completed) throw new Error("Titration required.");
  return value;
}
function prepared(input: Input) { return prepareTitrationTarget(input, node).changes[0].replacement; }
function fail(input: Input, code = Code.PreconditionFailed) { expect(() => prepared(input)).toThrowError(expect.objectContaining({ code })); }
function rehash(input: Input) {
  const { content_hash: _hash, ...content } = input.task.value.snapshot;
  Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
}
function expectMechanical(input: Input) {
  const before = structuredClone(input), original = parent(input), result = prepareTitrationTarget(input, node), task = result.changes[0].replacement;
  expect(result).toMatchObject({ device_id: input.device.entity_id, expected_device_version: input.device.version, now_ms: input.now_ms });
  expect(result.changes).toHaveLength(1); expect(createValidator(SimulationTaskEntitySchema)(task).valid).toBe(true);
  expect(task.value.progress).toMatchObject({ stage: TitrationStage.Target, node_index: original.node_index + 1, node_id: original.node_id,
    pending_unit_id: null, budget_nl: "575", used_steps: "0", reserved_steps: "0", vision_session_id: original.vision_session_id,
    dose_epoch: null, active_segment: null, refill_request: null, refill_stage: null, final_review: null, endpoint: null, clean_progress: null,
    transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Dispense, location: { kind: TransferLocationKind.Target, tube_id: 0 },
      selected_steps: "0", confirmed_steps: "0", source_id: fixtureId(41), batch_id: fixtureId(51), node_id: node, pending_unit_id: null,
      calibration_id: input.task.value.snapshot.calibrations.SYRINGE.calibration_id, calibration_version: input.task.value.snapshot.calibrations.SYRINGE.version } });
  expect(task.value.budgets).toEqual(input.task.value.budgets); expect(task.value.acceptance_resources).toEqual(input.task.value.acceptance_resources);
  expect(task.value.progress?.dependency_versions).toEqual(original.dependency_versions); expect(task.value.snapshot).toEqual(input.task.value.snapshot);
  expect(task.version).toBe(input.task.version + 1); expect(task.value.task_version).toBe(input.task.value.task_version + 1);
  expect(task.value.progress_seq).toBe(input.task.value.progress_seq + 1); expect(task.value.updated_at).toBe(new Date(input.now_ms).toISOString());
  expect(task.value.created_at).toBe(input.task.value.created_at); expect(task.value.started_at).toBe(input.task.value.started_at);
  expect(input).toEqual(before); return task;
}

describe("滴定首次目标机械准备", () => {
  it("按快照放行横移高度边界并拒绝越界一步", async () => {
    const input = structuredClone(await intake(false)), snapshot = input.task.value.snapshot;
    Reflect.set(snapshot, "z_geometry", { bottom_tip_mm: null, lateral_max_steps: 155000 });
    rehash(input);
    Reflect.set(input.device.value.resources.Z.position, "value", 155000);
    expect(prepared(input).value.progress).toMatchObject({ stage: TitrationStage.Target });
    Reflect.set(input.device.value.resources.Z.position, "value", 155001);
    fail(input);
  });
  it("首次检查Target/无传输从可信500.5nl余液构造零选量，预算与物理状态保持", () => {
    const input = direct(); Reflect.set(input.device.value.resources.Z.position, "value", 12);
    expect(parent(input)).toMatchObject({ stage: TitrationStage.Target, node_index: 1, transfer_progress: null, dependency_versions: { sources: [] } });
    expectMechanical(input);
  });
  it.each([false, true])("真实Worker完整取液及抬针Done后构造零选量并保留来源依赖（分数=%s）", async fraction => {
    const input = await intake(fraction), original = parent(input), selected_steps = fraction ? "199999" : "200000";
    expect(original).toMatchObject({ stage: TitrationStage.Aspirate, transfer_progress: { stage: TransferStage.Done, selected_steps, confirmed_steps: selected_steps } });
    expect(input.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
    expect(input.device.value.resources.Z.stopped).toMatchObject({ knowledge: StateCertainty.Known, value: true });
    expect(original.dependency_versions.sources).toHaveLength(1); expectMechanical(input);
  }, 60000);
  it("无需当前排液行程或预留额度，上下文及候选深冻结并隔离输入", () => {
    for (const direction of [AxisDirection.Positive, AxisDirection.Negative]) {
      const input = direct("50", "2"), profile = input.task.value.snapshot.resource_profiles.SYRINGE;
      Reflect.set(profile, "direction", direction); Reflect.set(profile, "max_delta", 1); rehash(input);
      const position = direction === AxisDirection.Positive ? profile.min_position : profile.max_position;
      Reflect.set(input.device.value.resources.SYRINGE.position, "value", position);
      const context = TitrationTargetContext.create(input), task = expectMechanical(input);
      expect(context).not.toHaveProperty("selected_steps"); expect(context).not.toHaveProperty("budget_index");
      expect(context.dependencies()).toEqual(parent(input).dependency_versions); expect(context.timestamp).toBe(new Date(input.now_ms).toISOString());
      expect(context.target.location).toEqual({ kind: TransferLocationKind.Target, tube_id: 0 }); expect(context.source.source_id).toBe(fixtureId(41));
      expect(Object.isFrozen(context)).toBe(true); expect(Object.isFrozen(context.device.value.resources)).toBe(true);
      expect(Object.isFrozen(task.value.budgets)).toBe(true); expect(Object.isFrozen(parent({ task }).transfer_progress)).toBe(true);
      Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"); Reflect.set(input.device.value.resources.SYRINGE.position, "value", position + 1);
      expect(context.device.value.resources.SYRINGE.position.value).toBe(position); expect(task.value.budgets[0]!.reserved_steps).toBe("0");
    }
  });
  it("空内容、分数不足脉冲、错来源批次、超容量及旧依赖拒绝", () => {
    const edits: readonly ((input: Input) => void)[] = [
      input => { Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "0", denominator: "1" }); },
      input => { Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "49", denominator: "2" }); },
      input => { Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(42)); },
      input => { Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(52)); },
      input => { Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "5000001", denominator: "1" }); },
      input => { Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1); },
    ];
    for (const edit of edits) { const input = direct(); edit(input); fail(input); }
  });
  it("未知物理量、无参考、未停止、能力或资源版本缺失及范围外拒绝", () => {
    const edits: readonly ((input: Input) => void)[] = [
      input => { Reflect.set(input.device.value.resources.SYRINGE, "position", createActionContext().device.value.resources.SYRINGE.position); },
      input => { Reflect.set(input.device.value.resources.SYRINGE.reference, "value", ReferenceKind.None); },
      input => { Reflect.set(input.device.value.resources.SYRINGE.stopped, "value", false); },
      input => { Reflect.set(input.device.value.capabilities.SYRINGE, "value", false); },
      input => { Reflect.set(input.device.value.resources.SYRINGE, "resource_version", null); },
      input => { Reflect.set(input.device.value.resources.SYRINGE.position, "value", input.task.value.snapshot.resource_profiles.SYRINGE.max_position + 1); },
      input => { Reflect.set(input.device.value.liquid_path.valve, "valve_version", null); },
      input => { Reflect.set(input.device.value.armed, "value", false); },
    ];
    for (const edit of edits) { const input = direct(); edit(input); fail(input); }
  });
  it("未完整确认、未Done、未安全抬针或重复目标传输拒绝", async () => {
    const input = await intake(true);
    const early = structuredClone(input); Reflect.set(parent(early).transfer_progress!, "stage", TransferStage.PostLift); fail(early, Code.InvalidState);
    const partial = structuredClone(input); Reflect.set(parent(partial).transfer_progress!, "confirmed_steps", "1"); fail(partial, Code.InvalidState);
    for (const edit of [(copy: Input) => Reflect.set(copy.device.value.resources.Z.position, "value", 1),
      (copy: Input) => Reflect.set(copy.device.value.resources.Z.stopped, "value", false),
      (copy: Input) => Reflect.set(copy.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "500", denominator: "1" })]) {
      const copy = structuredClone(input); edit(copy); fail(copy);
    }
    const first = direct(); fail({ ...first, task: prepared(first) }, Code.InvalidState);
    Reflect.set(parent(first), "stage", TitrationStage.Source); fail(first, Code.InvalidState);
  }, 60000);
  it("复核固定预算、项目资源、父初值、节点身份及时间", () => {
    for (const patch of [{ used_steps: "1" }, { reserved_steps: "1" }, { budget_nl: "600" }]) {
      const input = direct(); Object.assign(input.task.value.budgets[0]!, patch); fail(input, Code.InvalidState);
    }
    for (const patch of [{ used_steps: "1" }, { reserved_steps: "1" }, { budget_nl: "600" }, { node_index: 2 }, { vision_session_id: "invalid" }]) {
      const input = direct(); Object.assign(parent(input), patch); fail(input, Code.InvalidState);
    }
    const resource = direct(); Reflect.set(resource.task.value, "acceptance_resources", { ...resource.task.value.acceptance_resources!, projects: [] }); fail(resource, Code.InvalidState);
    const input = direct();
    for (const id of ["invalid", parent(input).node_id]) expect(() => prepareTitrationTarget(input, id)).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
    for (const now_ms of [Date.parse(input.task.value.updated_at) - 1, 0.5, Number.MAX_SAFE_INTEGER]) fail({ ...input, now_ms }, Code.InvalidState);
    const deps = direct(); Reflect.set(parent(deps), "dependency_versions", intakeDependencyVersions(deps.device, [{ source_id: fixtureId(41), batch_id: fixtureId(51),
      source_version: 1, inventory_id: fixtureId(41), inventory_version: 1 }])); fail(deps, Code.InvalidState);
  });
});
