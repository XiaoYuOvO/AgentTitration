import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { RefillRequestPhase, RefillStage } from "../../../contracts/src/titration-progress.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { TitrationIntakeErrorCode as IntakeCode } from "../../src/application/tasks/titration/titration-intake-context.js";
import { prepareTitrationRefill, TitrationRefillOperation } from "../../src/application/tasks/titration/titration-refill-preparation.js";
import { TitrationSegmentError, TitrationSegmentErrorCode as SegmentCode, TitrationSegmentRequestContext } from "../../src/application/tasks/titration/titration-segment-context.js";
import { TitrationSegmentExecutionStatus } from "../../src/application/tasks/titration/titration-segment-execution.js";
import { TitrationSegmentExecutor } from "../../src/application/tasks/titration/titration-segment-executor.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../src/domain/numeric.js";
import { segmentParent } from "../fixtures/titration-segment.js";
import { segmentExecutionRequest, titrationSegmentRuntime } from "../fixtures/titration-segment-runtime.js";

type Input = Parameters<typeof prepareTitrationRefill>[0];
type Runtime = Awaited<ReturnType<typeof titrationSegmentRuntime>>;
let runtime: Runtime | undefined;
let snapshot: Input;
let journalBytes: Buffer;
let journalCalls: number;
let originalDoseEpoch: string;
const transferNode = randomUUID();

function fixture(): Input { return structuredClone(snapshot); }
function stock(input: Input) {
  const source = segmentParent(input).transfer_progress;
  const inventory = input.inventories.find(value => value.entity_id === source?.source_id);
  if (!inventory || inventory.value.knowledge !== StateCertainty.Known) throw new Error("Known source inventory required.");
  return { ...inventory, value: inventory.value };
}
function matchWindow(input: Input): void {
  Reflect.set(input.window.commit.changes[0], "replacement", structuredClone(input.task));
}
function selected(input: Input) {
  return segmentParent({ task: prepareTitrationRefill(input, transferNode).changes[0].replacement }).transfer_progress?.selected_steps;
}
function failure(input: Input, code: IntakeCode | SegmentCode = IntakeCode.PreconditionFailed): void {
  const before = structuredClone(input);
  expect(() => prepareTitrationRefill(input, transferNode)).toThrowError(expect.objectContaining({ code }));
  expect(input).toEqual(before);
}
function expectDeepFrozen(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value)) expectDeepFrozen(child);
}

describe("滴定补取请求纯准备", () => {
  beforeAll(async () => {
    const env = await titrationSegmentRuntime(false, "1001");
    runtime = env;
    const initial = env.current().device.value.liquid_path.syringe_contents;
    expect(initial.knowledge).toBe(StateCertainty.Known);
    expect(initial.value?.volume_nl).toEqual({ numerator: "1001", denominator: "2" });
    originalDoseEpoch = env.window.commit.payload.dose_epoch;
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const first = segmentExecutionRequest(env.window);
    expect((await new TitrationSegmentExecutor(env.options).execute(env.session, env.binding_id, first)).status)
      .toBe(TitrationSegmentExecutionStatus.Succeeded);
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const opened = await env.writer.openNextVisionWindow(env.session, env.binding_id, first.request.request_id, {
      commit_id: randomUUID(), operation_id: randomUUID(), dose_epoch: randomUUID(),
      now_ms: Math.max(Date.now(), Date.parse(env.current().task.value.updated_at)),
    });
    expect(opened.status).toBe(WriteStatus.Durable);
    const current = env.current(), window = env.writer.readLatestVisionWindow(current.task.entity_id);
    if (!window) throw new Error("Actual latest subsequent window required.");
    expect(window.commit.payload.dose_epoch).not.toBe(originalDoseEpoch);
    const inventories = env.inventory_ids.map(id => {
      const inventory = env.writer.readInventory(id);
      if (!inventory) throw new Error("Current source inventory required.");
      return inventory;
    });
    snapshot = structuredClone({ task: current.task, device: current.device, inventories, window,
      request: segmentExecutionRequest(window, 0.00045).request,
      now_ms: Math.max(Date.now(), Date.parse(current.task.value.updated_at)) });
    journalBytes = Buffer.from(env.files.bytes);
    journalCalls = env.files.calls.length;
  }, 120000);

  afterAll(async () => {
    if (runtime) { runtime.session.release(runtime.binding_id); await runtime.port.close(); }
  });

  it("真实Worker已用100nl后，450nl请求按普通行程准备199904步且只推进单任务", () => {
    const input = fixture(), before = structuredClone(input), previous = segmentParent(input), inventory = stock(input);
    expect(input).not.toHaveProperty("execution_identity");
    expect(previous).toMatchObject({ stage: TitrationStage.Vision, used_steps: "4", reserved_steps: "0",
      active_segment: null, dose_epoch: input.request.dose_epoch, transfer_progress: { stage: TransferStage.Done } });
    expect(input.task.value.budgets[0]).toMatchObject({ budget_nl: "575", used_steps: "4", reserved_steps: "0" });
    expect(input.task.value.snapshot.actions.syringe_capacity_nl).toBe("5000000");
    expect(input.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "801", denominator: "2" });
    const prepared = prepareTitrationRefill(input, transferNode), task = prepared.changes[0].replacement;
    const source = input.task.value.snapshot.sources.find(value => value.source_id === inventory.entity_id);
    if (!source) throw new Error("Fixed refill source required.");
    expect(prepared).toMatchObject({ operation: TitrationRefillOperation.Prepare, segment_accepted: false,
      request: input.request, binding: input.window.commit.payload.binding, window_commit_id: input.window.commit.commit_id,
      device_id: input.device.entity_id, expected_device_version: input.device.version,
      inventory_id: inventory.entity_id, expected_inventory_version: inventory.version, now_ms: input.now_ms });
    expect(prepared.changes).toHaveLength(1);
    expect(prepared.changes[0]).toMatchObject({ expected_version: input.task.version });
    const expectedProgress = { ...previous, stage: TitrationStage.Refill, node_index: previous.node_index + 1,
      dose_epoch: null, refill_stage: RefillStage.Lift,
      refill_request: { request_id: input.request.request_id, logical_operation_id: input.request.logical_operation_id,
        dose_epoch: input.request.dose_epoch, phase: RefillRequestPhase.Refilling },
      dependency_versions: intakeDependencyVersions(input.device, [{ source_id: inventory.value.source_id,
        batch_id: source.batch_id, source_version: source.version,
        inventory_id: inventory.entity_id, inventory_version: inventory.version }]),
      transfer_progress: { node_id: transferNode, stage: TransferStage.Lift, direction: TransferDirection.Aspirate,
        location: { kind: TransferLocationKind.Source, source_id: inventory.entity_id },
        source_id: previous.transfer_progress!.source_id, batch_id: previous.transfer_progress!.batch_id,
        calibration_id: previous.transfer_progress!.calibration_id, calibration_version: previous.transfer_progress!.calibration_version,
        selected_steps: "199904", confirmed_steps: "0", pending_unit_id: null } };
    expect(task).toEqual({ ...input.task, version: input.task.version + 1, value: { ...input.task.value,
      task_version: input.task.value.task_version + 1, progress_seq: input.task.value.progress_seq + 1,
      updated_at: new Date(input.now_ms).toISOString(), progress: expectedProgress } });
    expect(task.value.inflight_unit).toBeNull();
    expect(prepared).not.toHaveProperty("unit");
    const contents = input.device.value.liquid_path.syringe_contents.value;
    if (!contents) throw new Error("Known refill contents required.");
    expect(input.device.value.resources.SYRINGE.position.value).toBe(96);
    expect(input.task.value.snapshot.resource_profiles.SYRINGE.max_position).toBe(200000);
    const intake = nominalVolumeNl(199904n, input.task.value.snapshot.calibrations.SYRINGE);
    expect(BigInt(intake.numerator)).toBe(4997600n * BigInt(intake.denominator));
    expect(adjustVolumeNl(contents.volume_nl, intake, 1)).toEqual({ numerator: "9996001", denominator: "2" });
    expect(input).toEqual(before);
    expect(runtime!.files.bytes).toEqual(journalBytes);
    expect(runtime!.files.calls).toHaveLength(journalCalls);
    expect(runtime!.current().task).toEqual(before.task);
    expect(runtime!.current().device).toEqual(before.device);
    expect(before.inventories.map(value => runtime!.writer.readInventory(value.entity_id))).toEqual(before.inventories);
  });

  it("共用请求上下文与补取候选深冻结，调用后修改原请求、窗口、库存和设备不影响候选", () => {
    const input = fixture(), before = structuredClone(input), context = TitrationSegmentRequestContext.create(input);
    const prepared = prepareTitrationRefill(input, transferNode), captured = structuredClone(prepared), capturedContext = structuredClone(context);
    expect(input).toEqual(before);
    expect(context.steps).toBe(18n); expect(context.remaining).toBeNull();
    expectDeepFrozen(context); expectDeepFrozen(prepared);
    Reflect.set(input.request, "volume_ml", 0.0001);
    Reflect.set(input.window.receipt, "event_id", randomUUID());
    Reflect.set(stock(input).value, "remaining", { numerator: "0", denominator: "1" });
    Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "0", denominator: "1" });
    Reflect.set(segmentParent(input), "vision_session_id", randomUUID());
    expect(prepared).toEqual(captured);
    expect(structuredClone(context)).toEqual(capturedContext);
  });

  it("当前400.5nl能覆盖400nl请求时返回InvalidState并保留开放窗口", () => {
    const input = fixture();
    Reflect.set(input.request, "volume_ml", 0.0004);
    expect(TitrationSegmentRequestContext.create(input).remaining).toEqual({ numerator: "1", denominator: "2" });
    failure(input, SegmentCode.InvalidState);
    expect(segmentParent(input).dose_epoch).toBe(input.request.dose_epoch);
  });

  it("超剩余475nl预算、旧nonce、陈旧任务设备版本及非规范请求沿用有限段拒绝", () => {
    const overBudget = fixture(); Reflect.set(overBudget.request, "volume_ml", 0.0005);
    expect(() => prepareTitrationRefill(overBudget, transferNode)).toThrow(TitrationSegmentError);
    failure(overBudget, SegmentCode.BudgetExceeded);
    const edits: ((input: Input) => void)[] = [
      input => Reflect.set(input.request, "dose_epoch", originalDoseEpoch),
      input => Reflect.set(input.task.value, "task_version", input.task.value.task_version + 1),
      input => Reflect.set(input.device, "version", input.device.version + 1),
      input => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", input.device.value.resources.SYRINGE.resource_version! + 1),
    ];
    for (const edit of edits) {
      const input = fixture(); edit(input);
      failure(input, edit === edits[3] ? SegmentCode.PreconditionFailed : SegmentCode.InvalidState);
    }
    const extra = fixture(); Reflect.set(extra.request, "extra", true); failure(extra, SegmentCode.InvalidInput);
  });

  it("完整容量扣除400.5nl后向下取整，容量不以剩余475nl预算封顶", () => {
    expect(selected(fixture())).toBe("199904");
    const capacityLimited = fixture(); Reflect.set(capacityLimited.device.value.resources.SYRINGE.position, "value", 0);
    expect(selected(capacityLimited)).toBe("199983");
    const limited = fixture(); Reflect.set(limited.task.value.snapshot.actions, "syringe_capacity_nl", "500"); matchWindow(limited);
    expect(selected(limited)).toBe("3");
    const tooSmall = fixture(); Reflect.set(tooSmall.task.value.snapshot.actions, "syringe_capacity_nl", "425"); matchWindow(tooSmall);
    failure(tooSmall, SegmentCode.PreconditionFailed);
  });

  it("库存扣预留、剩余行程和普通单段上限约束选量，补取后不足原450nl请求时拒绝", () => {
    const inventoryLimited = fixture(), inventory = stock(inventoryLimited);
    Reflect.set(inventory.value, "remaining", { numerator: "1001", denominator: "3" });
    Reflect.set(inventory.value, "reserved", { numerator: "1", denominator: "2" });
    expect(selected(inventoryLimited)).toBe("13");
    const travelLimited = fixture(), pump = travelLimited.device.value.resources.SYRINGE;
    Reflect.set(pump.position, "value", travelLimited.task.value.snapshot.resource_profiles.SYRINGE.max_position - 7);
    expect(selected(travelLimited)).toBe("7");
    Reflect.set(travelLimited.task.value.snapshot.resource_profiles.SYRINGE, "max_delta", 3); matchWindow(travelLimited);
    expect(selected(travelLimited)).toBe("3");
    Reflect.set(travelLimited.task.value.snapshot.resource_profiles.SYRINGE, "max_delta", 1); matchWindow(travelLimited); failure(travelLimited);
    for (const remaining of ["0", "24", "49"]) {
      const input = fixture(); Reflect.set(stock(input).value, "remaining", { numerator: remaining, denominator: "1" }); failure(input);
    }
    const barelyEnough = fixture(); Reflect.set(stock(barelyEnough).value, "remaining", { numerator: "50", denominator: "1" });
    expect(selected(barelyEnough)).toBe("2");
  });

  it("来源库存缺失、重复、批次不符和未决影响拒绝，传输节点须为新UUID", () => {
    const base = fixture(), inventory = stock(base);
    failure({ ...base, inventories: base.inventories.filter(value => value.entity_id !== inventory.entity_id) });
    failure({ ...base, inventories: [...base.inventories, inventory] });
    for (const patch of [{ batch_id: randomUUID() }, { unresolved_effects: [randomUUID()] }]) {
      const input = fixture(); Object.assign(stock(input).value, patch); failure(input);
    }
    const parent = segmentParent(base);
    for (const node of ["invalid", parent.node_id, parent.transfer_progress!.node_id])
      expect(() => prepareTitrationRefill(base, node)).toThrowError(expect.objectContaining({ code: IntakeCode.InvalidIdentity }));
  });

  it("当前目标、XYZ停止、排液阀、armed、针筒停止及同来源同批余液在纯准备前复核", () => {
    const edits: ((input: Input) => void)[] = [
      input => Reflect.set(input.device.value.resources.X.position, "value", input.device.value.resources.X.position.value! + 1),
      input => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      input => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", input.task.value.snapshot.actions.transfer_valve!.intake_us),
      input => Reflect.set(input.device.value.armed, "value", false),
      input => Reflect.set(input.device.value.resources.SYRINGE.stopped, "value", false),
      input => Reflect.set(input.device.value, "unresolved_effects", [randomUUID()]),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", randomUUID()),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", randomUUID()),
    ];
    for (const edit of edits) { const input = fixture(); edit(input); failure(input); }
    const cancelled = fixture(); Reflect.set(cancelled.task.value, "cancel_intent", true); matchWindow(cancelled);
    failure(cancelled, SegmentCode.InvalidState);
    failure({ ...fixture(), now_ms: Date.parse(snapshot.task.value.updated_at) - 1 }, SegmentCode.InvalidState);
  });
});
