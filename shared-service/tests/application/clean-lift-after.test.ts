import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationEffectOperation, SimulationPositionEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { nextPreCleanPosition } from "../../src/application/actions/clean-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { parallelPumpDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareCleanPositionAdvance } from "../../src/application/tasks/cleaning/clean-position-advance.js";
import { CleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { CleanPositionReservation } from "../../src/application/tasks/cleaning/clean-position-transition.js";
import { WaterPositionExecutionStatus as Status, WaterPositionExecutionCode as Code } from "../../src/application/tasks/primitives/water-position-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createCleanLiftAfterContext as fixture, cleanLiftAfterRuntime as runtime } from "../fixtures/clean-lift-after.js";
import { replayCleanPump as replay } from "../fixtures/clean-pump-runtime.js";
import { createWaterPositionObservation as saved, waterPositionBinding as binding } from "../fixtures/water-position.js";

function parent(input: ReturnType<typeof fixture>) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required."); return progress;
}
describe("默认单循环末次抬针", () => {
  it.each([false, true])("承接双泵成功并保留独立来源 %s 的原依赖", independent => {
    const input = fixture(independent), before = structuredClone(input), reservation = CleanPositionReservation.create(input), changes = reservation.reservation.changes;
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -input.device.value.resources.Z.position.value! } });
    expect(changes[0].replacement.value).toMatchObject({ inflight_unit: reservation.unit, progress: { clean_progress: { stage: CleanStage.LiftAfter, pending_unit_id: reservation.unit.unit_id } } });
    const result = reservation.settle({ ...input, task: changes[0].replacement, device: changes[1].replacement, now_ms: 8500 }, binding, saved(reservation), fixtureId(5801));
    const [task, device] = result.changes;
    expect(device.replacement.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, action_index: 0, progress: { completed: false, stage: AddStage.PreClean, delivered_steps: "0",
      pending_unit_id: null, clean_progress: { stage: CleanStage.Done, pending_unit_id: null, cycle_index: 0, cycle_count: 1, deadline_at: null } } });
    expect(task.replacement.value.progress?.dependency_versions).toEqual(parallelPumpDependencyVersions(device.replacement, parent(input).dependency_versions.sources));
    expect(task.replacement.value.progress?.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
    expect(device.replacement.value.liquid_path).toEqual(input.device.value.liquid_path);
    expect(device.replacement.value.resources.SYRINGE).toEqual(input.device.value.resources.SYRINGE);
    expect(device.replacement.value.resources.WATER).toEqual(input.device.value.resources.WATER);
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets); expect(input).toEqual(before);
  });
  it("安全高度停止已确认时纯推进，Z 停止未知时仍生成 MZ0", () => {
    const input = structuredClone(fixture()); Reflect.set(input.device.value.resources.Z.position, "value", 0);
    const decision = nextPreCleanPosition(input); expect(decision).toMatchObject({ kind: TransferPositionDecisionKind.Advance, next_progress: { clean_progress: { stage: CleanStage.Done } } });
    const draft = prepareCleanPositionAdvance(input, fixtureId(5802), { operation_id: fixtureId(5803) });
    expect(draft.changes).toHaveLength(1); expect(draft.changes[0].replacement.value.progress?.dependency_versions.sources).toEqual(parent(input).dependency_versions.sources);
    Reflect.set(input.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
    expect(nextPreCleanPosition(input)).toMatchObject({ kind: ExecutionUnitKind.Device, command: { operation: NativeOperation.MoveZ, params: { dz: 0 } }, next_progress: { clean_progress: { stage: CleanStage.Done } } });
  });
  it("两泵未知依据锁定，已知未停止、非空及旧 WATER 依赖暂停", () => {
    for (const pump of [DeviceResource.Syringe, DeviceResource.Water] as const) {
      const input = structuredClone(fixture()); Reflect.set(input.device.value.resources[pump], "stopped", createActionContext().device.value.resources[pump].stopped);
      expect(nextPreCleanPosition(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    }
    const edits = [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.WATER.stopped, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.WATER, "resource_version", 999)];
    for (const edit of edits) { const input = structuredClone(fixture()); edit(input); expect(nextPreCleanPosition(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false }); }
  });
  it("来源依据缺失或失配和多循环均不采用 done", () => {
    const edits = [(input: ReturnType<typeof fixture>) => Reflect.set(parent(input).dependency_versions, "sources", []),
      (input: ReturnType<typeof fixture>) => Reflect.set(parent(input).dependency_versions.sources[0]!, "source_version", 2),
      (input: ReturnType<typeof fixture>) => Reflect.set(parent(input).dependency_versions.sources[0]!, "batch_id", fixtureId(5804)),
      (input: ReturnType<typeof fixture>) => Reflect.set(parent(input).dependency_versions.sources[0]!, "inventory_id", fixtureId(5804)),
      (input: ReturnType<typeof fixture>) => { Reflect.set(input.task.value.snapshot.actions.pre_clean, "cycles", 2); Reflect.set(parent(input).clean_progress!, "cycle_count", 2);
        const { content_hash: _hash, ...content } = input.task.value.snapshot; Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex")); }];
    for (const edit of edits) { const input = structuredClone(fixture()); edit(input); expect(nextPreCleanPosition(input)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed }); }
  });
  it("独立模拟清洗链完成末次 MZ，私存及重放保留库存和两份来源依据", async () => {
    const env = await runtime(), actor = new CleanPositionExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(), inventories = env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id));
      expect((await actor.execute(env.request())).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -before.device.value.resources.Z.position.value! } });
      const after = env.current(); expect(after.device.value.resources.Z.position.value).toBe(0);
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { completed: false, stage: AddStage.PreClean, clean_progress: { stage: CleanStage.Done, pending_unit_id: null } } });
      expect(after.task.value.progress?.dependency_versions).toEqual(parallelPumpDependencyVersions(after.device, before.task.value.progress!.dependency_versions.sources));
      expect(after.task.value.progress?.dependency_versions.sources).toHaveLength(2);
      expect(env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id))).toEqual(inventories);
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.task.value.budgets).toEqual(before.task.value.budgets); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it.each(["来源", "阶段"])("私存拒绝丢失或篡改%s的末次抬针结算", async field => {
    const env = await runtime(), validate = createValidator(SimulationPositionEffectDraftSchema);
    try {
      const actor = new CleanPositionExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer),
        readInventory: env.writer.readInventory.bind(env.writer), async commit(draft) {
          const checked = validate(draft);
          if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) {
            const altered = structuredClone(checked.value), progress = altered.changes[0].replacement.value.progress;
            if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required.");
            if (field === "来源") Reflect.set(progress.dependency_versions, "sources", []);
            if (field === "阶段") Reflect.set(progress.clean_progress, "stage", CleanStage.IntakeValve);
            return env.writer.commit(altered);
          }
          return env.writer.commit(draft);
        } } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable });
      expect(env.current().task.value).toMatchObject({ inflight_unit: expect.any(Object), progress: { clean_progress: { stage: CleanStage.LiftAfter, pending_unit_id: expect.any(String) } } });
      expect(env.current().device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("抬针结算同步失败保留原预留及库存", async () => {
    const env = await runtime(), actor = new CleanPositionExecutor(env.options), fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected clean lift failure.", write_outcome: WriteOutcome.Uncertain };
    try {
      const inventories = env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id));
      env.files.beforeSync = async () => { const last = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
        if (last.payload.operation === SimulationEffectOperation.Position && last.payload.phase === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable });
      expect(env.current().task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.LiftAfter, pending_unit_id: expect.any(String) } });
      expect(env.current().device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
      expect(env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id))).toEqual(inventories);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
});
