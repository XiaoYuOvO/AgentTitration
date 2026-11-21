import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationPositionAdvanceDraftSchema } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { preCleanPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { createCleanPositionContext } from "../fixtures/clean-position.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { waterPositionBinding } from "../fixtures/water-position.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";

const segment = fixtureId(2600), commit = fixtureId(2601), operation = fixtureId(2602);
function currentDevice(input: ActionContext, device: ActionContext["device"]): ActionContext {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Add) throw new Error("Add required.");
  return { ...input, device, task: { ...input.task, value: { ...input.task.value, progress: { ...progress, dependency_versions: intakeDependencyVersions(device, []) } } } };
}
function zeroContext(stage = CleanStage.Lift): ActionContext {
  const input = createCleanPositionContext(stage), context = ValidatedTaskDefinition.create(input.task);
  if (!context) throw new Error("Fixed task required.");
  const target = context.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: context.snapshot.actions.pre_clean.waste_id });
  const at = (axis: typeof input.device.value.resources.Z, value: number) => {
    if (axis.position.knowledge !== StateCertainty.Known) throw new Error("Known position required.");
    return { ...axis, resource_version: null, position: { ...axis.position, value } };
  };
  const resources = input.device.value.resources;
  return currentDevice(input, { ...input.device, value: { ...input.device.value, platform_version: null, resources: { ...resources,
    X: at(resources.X, target.x_steps), Y: at(resources.Y, target.y_steps),
    Z: at(resources.Z, stage === CleanStage.Lower ? target.z_steps : stage === CleanStage.Inspect ? 100 : 0) } } });
}
async function setup(input = zeroContext()) {
  const files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: createSimulationJournalCodec(),
    initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, service_instance_id: waterPositionBinding.service_instance_id,
    segment_id: segment, enable_simulation_commits: true });
  const context = await seedWaterPosition(writer, input);
  return { files, writer, context };
}
function draft(input: ActionContext) {
  return preCleanPositionPolicy.prepareAdvance(input, commit, { operation_id: operation, unit_id: fixtureId(2603), communication_generation: fixtureId(2609), pico_request_id: 91 });
}
function replay(files: MemoryJournalFiles) {
  const source = new SimulationJournalReplay(2);
  for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), segment);
  return source;
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("前置清洗定位纯进度提交", () => {
  it.each([
    { stage: CleanStage.Inspect, next: CleanStage.Lift }, { stage: CleanStage.Lift, next: CleanStage.Waste },
    { stage: CleanStage.Waste, next: CleanStage.Lower }, { stage: CleanStage.Lower, next: CleanStage.IntakeValve },
  ])("$stage 只发布任务，重放及状态交接保留结果", async ({ stage, next }) => {
    const { writer, files, context } = await setup(zeroContext(stage)), before = structuredClone(context), candidate = draft(context);
    expect(createValidator(SimulationPositionAdvanceDraftSchema)(candidate).valid).toBe(true);
    expect(candidate.changes).toHaveLength(1); expect(candidate.input_event_ids).toEqual([]); expect(candidate.settlement_keys).toEqual([]);
    expect(candidate.correlation).toEqual({ task_id: context.task.entity_id, action_id: fixtureId(201), operation_id: operation });
    expect(Object.isFrozen(candidate.changes[0].replacement)).toBe(true); expect(context).toEqual(before);
    const first = await writer.commit(candidate); expect(first.status).toBe(WriteStatus.Durable);
    if (first.status !== WriteStatus.Durable) throw new Error("Durable advance required.");
    expect(await writer.commit(candidate)).toMatchObject({ status: WriteStatus.AlreadyCommitted, receipt: first.receipt, commit_id: commit });
    const task = writer.readTask(context.task.entity_id);
    expect(task).toEqual(candidate.changes[0].replacement);
    expect(task).toMatchObject({ version: context.task.version + 1, value: { task_version: context.task.value.task_version + 1,
      progress_seq: context.task.value.progress_seq + 1, updated_at: new Date(context.now_ms).toISOString(), inflight_unit: null,
      progress: { action: ActionType.Add, node_index: 2, pending_unit_id: null, delivered_steps: "0", batch_steps: "0",
        clean_progress: { stage: next, node_id: fixtureId(230), pending_unit_id: null, cycle_index: 0, cycle_count: 1 } } } });
    expect(task?.value.budgets).toEqual(context.task.value.budgets);
    expect(writer.readDevice(context.device.entity_id)).toEqual(context.device);
    for (const inventory of context.inventories) expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
    const source = replay(files); expect(source.readTask(context.task.entity_id)).toEqual(task); expect(source.readDevice(context.device.entity_id)).toEqual(context.device);
    const copy = SimulationJournalReplay.claimRecoveryState(source.sealForRecovery(), 2, source.status().last_verified_boundary, fixtureId(2604));
    expect(copy.business.readTask(context.task.entity_id)).toEqual(task); expect(copy.business.readDevice(context.device.entity_id)).toEqual(context.device);
  });
  it("非零位移、停止未知及完整依赖失配均拒绝推进", () => {
    const input = zeroContext(), resources = input.device.value.resources, old = createActionContext().device.value.resources.Z.stopped;
    const unknown = currentDevice(input, { ...input.device, value: { ...input.device.value, resources: { ...resources, Z: { ...resources.Z, stopped: old } } } });
    const changed = { ...input, device: { ...input.device, value: { ...input.device.value, liquid_path: { ...input.device.value.liquid_path, version: input.device.value.liquid_path.version + 1 } } } };
    for (const invalid of [createCleanPositionContext(CleanStage.Lift), unknown, changed]) {
      const before = structuredClone(invalid);
      expect(() => draft(invalid)).toThrowError(expect.objectContaining({ code: WaterPositionErrorCode.PreconditionFailed })); expect(invalid).toEqual(before);
    }
  });
  it("普通添加及未支持动作拒绝进入静态工厂", () => {
    const input = zeroContext(), progress = input.task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed) throw new Error("Active add required.");
    expect(() => draft({ ...input, task: { ...input.task, value: { ...input.task.value, progress: { ...progress, stage: AddStage.Source, clean_progress: null } } } })).toThrow();
    expect(() => draft(createActionContext())).toThrowError(expect.objectContaining({ code: WaterPositionErrorCode.InvalidState }));
  });
  it("篡改子阶段和预算时不追加记录", async () => {
    const { writer, files, context } = await setup(), candidate = draft(context), replacement = candidate.changes[0].replacement, progress = replacement.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required.");
    const values = [{ ...replacement.value, progress: { ...progress, clean_progress: { ...progress.clean_progress, stage: CleanStage.IntakeValve } } },
      { ...replacement.value, budgets: replacement.value.budgets.map(budget => ({ ...budget, used_steps: "1" })) }];
    for (const value of values) {
      const bytes = Buffer.from(files.bytes);
      expect((await writer.commit({ ...candidate, changes: [{ ...candidate.changes[0], replacement: { ...replacement, value } }] })).status).toBe(WriteStatus.Rejected);
      expect(files.bytes).toEqual(bytes); expect(writer.readTask(context.task.entity_id)).toEqual(context.task);
    }
  });
  it("同步前旧任务可见，同步成功后发布", async () => {
    const { writer, files, context } = await setup(), entered = gate(), released = gate(), candidate = draft(context);
    files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = writer.commit(candidate); await entered.promise;
    try { expect(writer.readTask(context.task.entity_id)).toEqual(context.task); expect(writer.readDevice(context.device.entity_id)).toEqual(context.device); }
    finally { released.release(); }
    expect((await pending).status).toBe(WriteStatus.Durable); expect(writer.readTask(context.task.entity_id)).toEqual(candidate.changes[0].replacement);
  });
  it("同步失败保留旧任务和设备", async () => {
    const { writer, files, context } = await setup();
    files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected sync failure.", write_outcome: WriteOutcome.Uncertain };
    expect((await writer.commit(draft(context))).status).toBe(WriteStatus.StorageFault);
    expect(writer.readTask(context.task.entity_id)).toEqual(context.task); expect(writer.readDevice(context.device.entity_id)).toEqual(context.device);
  });
  it("恢复后任务中断，未提交的旧候选不能推进", async () => {
    const { writer, files, context } = await setup(), candidate = draft(context), source = replay(files), recoveredFiles = new MemoryJournalFiles();
    const recovered = new JournalWriter({ files: recoveredFiles, handle: recoveredFiles.handle, codec: createSimulationJournalCodec(), initial_offset: 0,
      last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: fixtureId(2605),
      segment_id: fixtureId(2604), enable_simulation_commits: true, recovery_source: source.sealForRecovery() });
    expect((await recovered.commitRecovery({ commit_id: fixtureId(2606), recovery_event_id: fixtureId(2607),
      operation_id: fixtureId(2608), now_ms: 2000 })).status).toBe(WriteStatus.Durable);
    expect(recovered.readTask(context.task.entity_id)?.value.status).toBe(TaskStatus.Interrupted);
    const before = recovered.readTask(context.task.entity_id), bytes = Buffer.from(recoveredFiles.bytes);
    expect((await recovered.commit(candidate)).status).toBe(WriteStatus.Rejected); expect(recovered.readTask(context.task.entity_id)).toEqual(before); expect(recoveredFiles.bytes).toEqual(bytes);
    expect(writer.readTask(context.task.entity_id)).toEqual(context.task);
  });
});
