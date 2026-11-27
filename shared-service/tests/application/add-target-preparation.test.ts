import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { AddTargetDraftSchema } from "../../../contracts/src/add-lifecycle-commit.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { createHash } from "node:crypto";
import { prepareAddTarget, prepareAddTargetCommit } from "../../src/application/tasks/transfer/add/index.js";
import { AddIntakeError, AddIntakeErrorCode as Code } from "../../src/application/actions/add/index.js";
import { intakeDependencyVersions } from "../../src/application/actions/transfer/index.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createAddTargetContext as fixture } from "../fixtures/add-target.js";

function parent(input: ReturnType<typeof fixture>) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.transfer_progress) throw new Error("Add transfer required."); return progress;
}
function rehash(input: ReturnType<typeof fixture>) {
  const { content_hash: _hash, ...content } = input.task.value.snapshot;
  Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
}
describe("添加首次目标批次准备", () => {
  it("沿用完整取液及抬针的本批量，只预留目标预算并生成新目标节点", () => {
    const input = structuredClone(fixture()), before = structuredClone(input), original = input.task.value.progress!, result = prepareAddTarget(input, fixtureId(6801));
    const task = result.changes[0].replacement;
    expect(result.changes).toHaveLength(1); expect(result.expected_device_version).toBe(input.device.version);
    expect(task.value.progress).toMatchObject({ stage: AddStage.Target, batch_index: 0, batch_steps: "100", delivered_steps: "0", clean_progress: null,
      transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Dispense, location: { kind: TransferLocationKind.Target, tube_id: 0 },
        selected_steps: "100", confirmed_steps: "0", node_id: fixtureId(6801), pending_unit_id: null } });
    expect(task.value.budgets).toEqual(input.task.value.budgets.map(budget => ({ ...budget, reserved_steps: "100" })));
    expect(task.value.progress?.dependency_versions).toEqual(original.dependency_versions);
    expect(task.version).toBe(input.task.version + 1); expect(task.value.task_version).toBe(input.task.value.task_version + 1);
    expect(task.value.progress_seq).toBe(input.task.value.progress_seq + 1); expect(task.value.progress!.node_index).toBe(original.node_index + 1);
    expect(task.value.updated_at).toBe(new Date(input.now_ms).toISOString()); expect(input).toEqual(before); expect(Object.isFrozen(task.value.budgets)).toBe(true);
    expect(Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1")).toBe(true);
    expect(input.task.value.budgets[0]!.reserved_steps).toBe("1"); expect(task.value.budgets[0]!.reserved_steps).toBe("100");
  });
  it("按任务快照中的横移上限核对取液后的 Z 位置", () => {
    const input = structuredClone(fixture()), z = input.device.value.resources.Z;
    Reflect.set(input.task.value.snapshot, "z_geometry", { bottom_tip_mm: null, lateral_max_steps: 155000 });
    rehash(input);
    for (const position of [154999, 155000]) {
      Reflect.set(z.position, "value", position);
      expect(prepareAddTarget(input, fixtureId(6801)).changes[0].replacement.value.progress).toMatchObject({ stage: AddStage.Target });
    }
    Reflect.set(z.position, "value", 155001);
    expect(() => prepareAddTarget(input, fixtureId(6801))).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    Reflect.set(z.position, "value", 155000);
    Reflect.set(z.stopped, "value", false);
    expect(() => prepareAddTarget(input, fixtureId(6801))).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
  });
  it("提交固定动作及父节点并清理原生关联", () => {
    const input = fixture(), identity = { parent_node_id: input.task.value.progress!.node_id, transfer_node_id: fixtureId(6801), commit_id: fixtureId(6802), operation_id: fixtureId(6803),
      correlation: { unit_id: fixtureId(6804), communication_generation: fixtureId(6805), pico_request_id: 8, member_index: 1 } };
    const draft = prepareAddTargetCommit(input, identity); expect(createValidator(AddTargetDraftSchema)(draft).valid).toBe(true);
    expect(draft.correlation).toEqual({ task_id: input.task.entity_id, action_id: input.task.value.progress!.action_id, operation_id: identity.operation_id });
    expect(draft.payload).not.toHaveProperty("inventory_id"); expect(draft.changes).toHaveLength(1);
    expect(() => prepareAddTargetCommit(input, { ...identity, parent_node_id: fixtureId(6899) })).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
  });
  it("非 Done、错误确认量、内容、安全高度及旧依赖均阻止准备", () => {
    const input = fixture(), edits = [
      (copy: typeof input) => Reflect.set(parent(copy).transfer_progress!, "stage", TransferStage.PostLift),
      (copy: typeof input) => Reflect.set(parent(copy).transfer_progress!, "confirmed_steps", "99"),
      (copy: typeof input) => Reflect.set(copy.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "2499", denominator: "1" }),
      (copy: typeof input) => Reflect.set(copy.device.value.resources.Z.position, "value", 1),
      (copy: typeof input) => Reflect.set(copy.device.value.resources.SYRINGE, "resource_version", null),
    ];
    for (const edit of edits) { const copy = structuredClone(input); edit(copy); expect(() => prepareAddTarget(copy, fixtureId(6801))).toThrow(AddIntakeError); }
    for (const node_id of [input.task.value.progress!.node_id, parent(input).transfer_progress!.node_id])
      expect(() => prepareAddTarget(input, node_id)).toThrowError(expect.objectContaining({ code: Code.InvalidIdentity }));
  });
  it.each([AxisDirection.Positive, AxisDirection.Negative])("资源方向 %s 的返回行程须覆盖原本批量", direction => {
    const input = structuredClone(fixture()), pump = input.device.value.resources.SYRINGE;
    Reflect.set(input.task.value.snapshot.resource_profiles.SYRINGE, "direction", direction); rehash(input);
    if (pump.position.knowledge !== StateCertainty.Known) throw new Error("Known pump required.");
    Reflect.set(pump.position, "value", direction === AxisDirection.Positive ? 100 : 0);
    Reflect.set(input.task.value.progress!, "dependency_versions", intakeDependencyVersions(input.device, input.task.value.progress!.dependency_versions.sources));
    expect(prepareAddTarget(input, fixtureId(6801)).changes[0].replacement.value.budgets[0]!.reserved_steps).toBe("100");
    Reflect.set(pump.position, "value", direction === AxisDirection.Positive ? 0 : input.task.value.snapshot.resource_profiles.SYRINGE.max_position);
    expect(() => prepareAddTarget(input, fixtureId(6801))).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
  });
});
