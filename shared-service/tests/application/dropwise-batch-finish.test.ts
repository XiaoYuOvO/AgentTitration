import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { CommunicationState, MotionMode, ReferenceKind, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationTaskEntitySchema } from "../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { DropwiseDispenseLiftContext } from "../../src/application/actions/dropwise-dispense-lift.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DropwiseBatchContext } from "../../src/application/tasks/transfer/dropwise-batch-context.js";
import { prepareDropwiseBatchFinish } from "../../src/application/tasks/transfer/dropwise-batch-finish.js";
import { DropwiseDispenseLiftReservation } from "../../src/application/tasks/transfer/dropwise-dispense-lift-transition.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode as Code } from "../../src/application/tasks/transfer/dropwise-intake-context.js";
import { prepareDropwiseTarget } from "../../src/application/tasks/transfer/dropwise-target-preparation.js";
import { fillPlanDefaults } from "../../src/domain/fixed-plan.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createDropwiseDispenseLiftInput } from "../fixtures/dropwise-dispense-lift.js";
import { createWaterPositionObservation, waterPositionBinding as binding } from "../fixtures/water-position.js";

type LiftInput = ReturnType<typeof createDropwiseDispenseLiftInput>;
type PreparePump = Parameters<typeof createDropwiseDispenseLiftInput>[1];
function parent(input: Pick<LiftInput, "task">) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Dropwise || progress.completed) throw new Error("Dropwise required.");
  return progress;
}
function action(input: Pick<LiftInput, "task">) {
  const value = input.task.value.plan.move_list[0];
  if (value?.action !== ActionType.Dropwise) throw new Error("Dropwise action required.");
  return value;
}
function done(completed_intake = false, prepare?: PreparePump) {
  const input = createDropwiseDispenseLiftInput(completed_intake, prepare), lift = DropwiseDispenseLiftReservation.create(input);
  const saved = createWaterPositionObservation(lift), command = lift.unit.command, observation = saved.fact.observation;
  if (command.operation !== NativeOperation.MoveZ || observation.kind !== ObservationKind.Terminal
    || observation.result.operation !== NativeOperation.MoveZ || observation.result.result_code !== TerminalCode.Ok) throw new Error("Lift success required.");
  const corrected = { ...saved, fact: { ...saved.fact, observation: { ...observation, result: { ...observation.result,
    payload: { ...observation.result.payload, resource_version: command.params.z_version + 2 } } } } };
  const settled = lift.settle({ task: lift.reservation.changes[0].replacement, device: lift.reservation.changes[1].replacement, now_ms: 27000 },
    binding, corrected, fixtureId(7500));
  return structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 28000 });
}
type Input = ReturnType<typeof done>;
function fourth(fraction_only = false) {
  return done(true, pump => {
    Object.assign(parent(pump), { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 });
    Reflect.set(parent(pump).transfer_progress!, "selected_steps", "1");
    Object.assign(pump.task.value.budgets[0]!, { used_steps: "7", reserved_steps: "1" });
    if (fraction_only) Reflect.set(pump.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "51", denominator: "2" });
  });
}
function final(empty = false, post_clean_count = 0) {
  return done(true, pump => {
    Object.assign(parent(pump), { portion_index: 9, portion_steps: "3", portion_delivered_steps: "0", delivered_steps: "20", batch_index: 2, deadline_at: new Date(pump.now_ms).toISOString() });
    Reflect.set(parent(pump).transfer_progress!, "selected_steps", "3");
    Object.assign(pump.task.value.budgets[0]!, { used_steps: "20", reserved_steps: "3" });
    Reflect.set(action(pump), "post_clean_count", post_clean_count);
    if (empty) Reflect.set(pump.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "75", denominator: "1" });
  });
}
function fail(input: Input, code = Code.PreconditionFailed, clean_node_id: string | null = null) {
  expect(() => prepareDropwiseBatchFinish(input, clean_node_id)).toThrowError(DropwiseIntakeError);
  expect(() => prepareDropwiseBatchFinish(input, clean_node_id)).toThrowError(expect.objectContaining({ code }));
}
function rehash(input: Input) {
  const { content_hash: _hash, ...content } = input.task.value.snapshot;
  Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
}
function expectHandoff(input: Input, result: ReturnType<typeof prepareDropwiseBatchFinish>) {
  const task = result.changes[0].replacement;
  expect(result).toMatchObject({ device_id: input.device.entity_id, expected_device_version: input.device.version, now_ms: input.now_ms });
  expect(result.changes).toHaveLength(1);
  expect(result.changes[0]).toMatchObject({ entity_kind: EntityKind.Task, entity_id: input.task.entity_id, expected_version: input.task.version });
  expect(createValidator(SimulationTaskEntitySchema)(task).valid).toBe(true);
  expect(task.version).toBe(input.task.version + 1);
  expect(task.value.task_version).toBe(input.task.value.task_version + 1);
  expect(task.value.progress_seq).toBe(input.task.value.progress_seq + 1);
  expect(task.value.updated_at).toBe(new Date(input.now_ms).toISOString());
  expect(task.value.budgets).toEqual(input.task.value.budgets);
  expect(task.value.progress).toMatchObject({ node_id: parent(input).node_id, node_index: parent(input).node_index + 1,
    completed: false, pending_unit_id: null, transfer_progress: null });
  expect(task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(input.device, parent(input).dependency_versions.sources));
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(task.value.progress)).toBe(true);
}

describe("滴加批次收尾纯交接", () => {
  it("第四份部分排液后复用完整脉冲进入Target，份与批次保持且不重复计量", () => {
    const input = fourth(), before = structuredClone(input), context = DropwiseBatchContext.create(input);
    expect(context.completed).toBeInstanceOf(DropwiseDispenseLiftContext);
    expect(context.completed.transfer).toMatchObject({ stage: TransferStage.Done, selected_steps: "1", confirmed_steps: "1" });
    expect(context.completed.progress).toMatchObject({ stage: DropwiseStage.Dispense, portion_index: 3, portion_steps: "3", portion_delivered_steps: "2", delivered_steps: "8", batch_index: 2, deadline_at: null });
    const result = prepareDropwiseBatchFinish(input, null), task = result.changes[0].replacement;
    expectHandoff(input, result);
    expect(task.value.progress).toMatchObject({ stage: DropwiseStage.Target, portion_index: 3, portion_steps: "3", portion_delivered_steps: "2", delivered_steps: "8", batch_index: 2, deadline_at: null, clean_progress: null });
    expect(task.value.budgets[0]).toMatchObject({ used_steps: "8", reserved_steps: "0" });
    const next = prepareDropwiseTarget({ ...input, task }, fixtureId(7501)).changes[0].replacement;
    expect(next.value.progress).toMatchObject({ portion_index: 3, portion_delivered_steps: "2", delivered_steps: "8", batch_index: 2, transfer_progress: { selected_steps: "1", confirmed_steps: "0" } });
    expect(next.value.budgets[0]).toMatchObject({ used_steps: "8", reserved_steps: "1" });
    expect(input).toEqual(before);
  });
  it("相同第四份部分排液后仅余半纳升时进入Source，只推进容量批次", () => {
    const input = fourth(true), before = structuredClone(input), result = prepareDropwiseBatchFinish(input, null);
    expect(input.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "1", denominator: "2" });
    expectHandoff(input, result);
    expect(result.changes[0].replacement.value.progress).toMatchObject({ stage: DropwiseStage.Source, portion_index: 3, portion_steps: "3",
      portion_delivered_steps: "2", delivered_steps: "8", batch_index: 3, deadline_at: null, clean_progress: null });
    expect(input).toEqual(before);
  });
  it.each([
    { name: "首份", portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", selected: "2", next_index: 1, delivered: "2", batch_index: 0 },
    { name: "第四份", portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", selected: "2", next_index: 4, delivered: "9", batch_index: 2 },
  ])("$name：满份后进入下一固定份Interval，晚于期限的交接仍保留泵结算期限", entry => {
    const input = done(true, pump => {
      Object.assign(parent(pump), { portion_index: entry.portion_index, portion_steps: entry.portion_steps,
        portion_delivered_steps: entry.portion_delivered_steps, delivered_steps: entry.delivered_steps, batch_index: entry.batch_index });
      Reflect.set(parent(pump).transfer_progress!, "selected_steps", entry.selected);
      Object.assign(pump.task.value.budgets[0]!, { used_steps: entry.delivered_steps, reserved_steps: entry.selected });
    });
    const deadline = new Date(25000 + input.task.value.snapshot.actions.dropwise_interval_ms).toISOString();
    expect(parent(input).deadline_at).toBe(deadline);
    input.now_ms = Math.max(input.now_ms, Date.parse(deadline) + 1000);
    const before = structuredClone(input), result = prepareDropwiseBatchFinish(input, null);
    expectHandoff(input, result);
    expect(result.changes[0].replacement.value.progress).toMatchObject({ stage: DropwiseStage.Interval, portion_index: entry.next_index,
      portion_steps: "2", portion_delivered_steps: "0", delivered_steps: entry.delivered, batch_index: entry.batch_index, deadline_at: deadline, clean_progress: null });
    expect(input).toEqual(before);
  });
  it("最终份从20真实排液3步完成23，保留可信余液进入无期限PostClean", () => {
    const input = final(), before = structuredClone(input), result = prepareDropwiseBatchFinish(input, null);
    expectHandoff(input, result);
    expect(result.changes[0].replacement.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, portion_index: 9, portion_steps: "3",
      portion_delivered_steps: "3", delivered_steps: "23", batch_index: 2, deadline_at: null, clean_progress: null });
    expect(input.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "1001", denominator: "2" });
    expect(result.changes[0].replacement.value.budgets[0]).toMatchObject({ used_steps: "23", reserved_steps: "0" });
    expect(input).toEqual(before);
  });
  it("后清洗1次且真实排液后空内容时建立固定Post/Inspect子进度", () => {
    const input = final(true, 1), result = prepareDropwiseBatchFinish(input, fixtureId(7502));
    expect(input.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
    expectHandoff(input, result);
    expect(result.changes[0].replacement.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, deadline_at: null,
      clean_progress: { strategy: CleanStrategy.Post, stage: CleanStage.Inspect, cycle_index: 0, cycle_count: 1,
        waste_id: input.task.value.snapshot.actions.post_clean.waste_id, node_id: fixtureId(7502), deadline_at: null, pending_unit_id: null } });
  });
  it("需要后置清洗且有余液时普通暂停，保留针筒内容及清洗节点", () => {
    const nonempty = final(false, 1), before = structuredClone(nonempty);
    const stopped = prepareDropwiseBatchFinish(nonempty, fixtureId(7502)).changes[0].replacement.value;
    expect(stopped).toMatchObject({ status: "paused", pause: { locked: false, reason: "residue_remaining" },
      progress: { stage: DropwiseStage.PostClean, clean_progress: { node_id: fixtureId(7502) } } });
    expect(nonempty).toEqual(before);
    const empty = final(true, 1), progress = parent(empty);
    for (const id of [null, "invalid", progress.node_id, progress.transfer_progress!.node_id]) fail(empty, Code.InvalidIdentity, id);
  });
  it("后清洗次数0或省略时清洗节点须为空，非最终交接同样不接受节点", () => {
    const input = final();
    fail(input, Code.InvalidIdentity, fixtureId(7502));
    Reflect.deleteProperty(action(input), "post_clean_count");
    Reflect.set(input.task.value, "plan", fillPlanDefaults(input.task.value.plan));
    expect(action(input).post_clean_count).toBe(0);
    expect(prepareDropwiseBatchFinish(input, null).changes[0].replacement.value.progress).toMatchObject({ stage: DropwiseStage.PostClean, clean_progress: null });
    fail(fourth(), Code.InvalidIdentity, fixtureId(7502));
    fail(done(), Code.InvalidIdentity, fixtureId(7502));
  });
  it("后清洗使用独立固定废液位，无法解析时拒绝", () => {
    const input = final(true, 1), snapshot = input.task.value.snapshot, original = snapshot.layout.waste_positions[0]!;
    Reflect.set(snapshot.layout, "waste_positions", [...snapshot.layout.waste_positions, { ...original, waste_id: fixtureId(7503), x: 7.4 }]);
    Reflect.set(snapshot.actions.post_clean, "waste_id", fixtureId(7503)); rehash(input);
    expect(prepareDropwiseBatchFinish(input, fixtureId(7502)).changes[0].replacement.value.progress).toMatchObject({ clean_progress: { waste_id: fixtureId(7503) } });
    expect(snapshot.actions.pre_clean.waste_id).toBe(original.waste_id);
    Reflect.set(snapshot.actions.post_clean, "waste_id", fixtureId(7599)); rehash(input);
    fail(input, Code.PreconditionFailed, fixtureId(7502));
  });
  it("父子身份、固定份、两层计量、确认量和唯一预算失配映射InvalidState", () => {
    const base = fourth();
    for (const mutate of [
      (input: Input) => Reflect.set(parent(input), "action_id", fixtureId(7599)),
      (input: Input) => Reflect.set(input.device.value, "device_id", fixtureId(7599)),
      (input: Input) => Reflect.set(parent(input).dependency_versions.sources[0]!, "source_version", 999),
      (input: Input) => Reflect.set(parent(input), "portion_steps", "2"),
      (input: Input) => Reflect.set(parent(input), "portion_delivered_steps", "1"),
      (input: Input) => Reflect.set(parent(input), "delivered_steps", "7"),
      (input: Input) => Reflect.set(parent(input).transfer_progress!, "confirmed_steps", "0"),
      (input: Input) => Reflect.set(parent(input).transfer_progress!, "selected_steps", "0"),
      (input: Input) => Reflect.set(parent(input).transfer_progress!, "calibration_version", 999),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "7"),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"),
      (input: Input) => Reflect.set(input.task.value, "budgets", [...input.task.value.budgets, structuredClone(input.task.value.budgets[0]!)]),
    ]) { const input = structuredClone(base); mutate(input); fail(input, Code.InvalidState); }
  });
  it("未完成抬针、父阶段错误及部分或满份期限失配拒绝", () => {
    const early = createDropwiseDispenseLiftInput();
    expect(() => DropwiseBatchContext.create(early)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    const partial = fourth(); Reflect.set(parent(partial), "stage", DropwiseStage.Target); fail(partial, Code.InvalidState);
    const notDone = fourth(); Reflect.set(parent(notDone).transfer_progress!, "stage", TransferStage.LiftAfter); fail(notDone, Code.InvalidState);
    const full = done(); Reflect.set(parent(full), "deadline_at", null); fail(full, Code.InvalidState);
    for (const input of [fourth(), final()]) { Reflect.set(parent(input), "deadline_at", new Date(30000).toISOString()); fail(input, Code.InvalidState); }
  });
  it("倒退时间、无效当前时间及创建开始更新顺序错误拒绝", () => {
    const base = fourth();
    for (const now_ms of [Date.parse(base.task.value.updated_at) - 1, 1.5]) fail({ ...base, now_ms }, Code.InvalidState);
    for (const mutate of [
      (input: Input) => Reflect.set(input.task.value, "created_at", new Date(Date.parse(input.task.value.started_at!) + 1).toISOString()),
      (input: Input) => Reflect.set(input.task.value, "started_at", new Date(input.now_ms).toISOString()),
    ]) { const input = structuredClone(base); mutate(input); fail(input, Code.InvalidState); }
  });
  it("未Z0、XY偏离、未停止、能力参考和许可不足拒绝", () => {
    const base = fourth();
    for (const mutate of [
      (input: Input) => Reflect.set(input.device.value.resources.Z.position, "value", 1),
      (input: Input) => Reflect.set(input.device.value.resources.X.position, "value", input.device.value.resources.X.position.value! + 1),
      (input: Input) => Reflect.set(input.device.value.resources.Y.position, "value", input.device.value.resources.Y.position.value! + 1),
      ...(["X", "Y", "Z", "SYRINGE"] as const).map(resource => (input: Input) => Reflect.set(input.device.value.resources[resource].stopped, "value", false)),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE.reference, "value", ReferenceKind.None),
      (input: Input) => Reflect.set(input.device.value.capabilities.SYRINGE, "value", false),
      (input: Input) => Reflect.set(input.device.value.armed, "value", false),
      (input: Input) => Reflect.set(input.device.value, "comm_state", CommunicationState.Unsynced),
      (input: Input) => Reflect.set(input.device.value, "mode", MotionMode.Running),
    ]) { const input = structuredClone(base); mutate(input); fail(input); }
  });
  it("旧完整依赖、异来源批次、unknown、未决影响和超容量拒绝", () => {
    const base = fourth(), unknown = createActionContext();
    expect(parent(base).dependency_versions.sources).toHaveLength(1);
    for (const mutate of [
      (input: Input) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", 999),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(42)),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(7599)),
      (input: Input) => Reflect.set(input.device.value, "liquid_path", unknown.device.value.liquid_path),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "position", unknown.device.value.resources.SYRINGE.position),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "stopped", unknown.device.value.resources.SYRINGE.stopped),
      (input: Input) => Reflect.set(input.device.value.resources.Z, "stopped", unknown.device.value.resources.Z.stopped),
      (input: Input) => Reflect.set(input.device.value, "unresolved_effects", [fixtureId(7599)]),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: (BigInt(input.task.value.snapshot.actions.syringe_capacity_nl) + 1n).toString(), denominator: "1" }),
    ]) { const input = structuredClone(base); mutate(input); fail(input); }
  });
  it("上下文及单任务候选深复制冻结，输入后续变化不污染捕获", () => {
    const input = fourth(), before = structuredClone(input), context = DropwiseBatchContext.create(input), result = prepareDropwiseBatchFinish(input, null);
    const captured = structuredClone({ task: context.completed.task, device: context.completed.device, result });
    expect(input).toEqual(before);
    Reflect.set(parent(input), "portion_steps", "999");
    Reflect.set(input.task.value.budgets[0]!, "used_steps", "999");
    Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
    expect({ task: context.completed.task, device: context.completed.device, result }).toEqual(captured);
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.completed.device.value.liquid_path.syringe_contents.value)).toBe(true);
    expect(Object.isFrozen(context.completed.task.value.budgets)).toBe(true);
    expect(Object.isFrozen(result.changes[0].replacement.value.budgets)).toBe(true);
  });
});
