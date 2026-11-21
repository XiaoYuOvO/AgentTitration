import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationBusinessRecordSchema, SimulationPositionEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TitrationLifecycleOperation } from "../../../contracts/src/titration-lifecycle-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { TitrationTargetPositionExecutor, TitrationTargetPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { TitrationSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { TitrationIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { AddTargetPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseTargetPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { titrationTargetPositionRuntime as setup } from "../fixtures/titration-target-position.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function parent(task: Runtime["input"]["task"]) {
  const progress = task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Titration target required.");
  return progress;
}
function views(env: Runtime) { return { ...env.current(), inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)) }; }
function replay(env: Runtime, bytes = env.files.bytes, current = views(env)) {
  const source = new SimulationJournalReplay(2);
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); }
  return source;
}
function rejectReplay(env: Runtime, candidate: SimulationPositionEffectDraft, bytes: Buffer, current: ReturnType<typeof views>) {
  const source = replay(env, bytes, current), boundary = source.status().last_verified_boundary!, { event_type, correlation, payload, ...fields } = candidate;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
    event_id: randomUUID(), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString() });
  expect(createValidator(SimulationBusinessRecordSchema)(JSON.parse(Buffer.from(encoded.bytes).toString("utf8"))).valid).toBe(true);
  expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow(); expect(source.status().last_verified_boundary).toEqual(boundary);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); }
}
async function readyMove(env: Runtime) {
  await env.advance();
  if (env.current().device.value.platform_version === null) expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function unknownMove(result: NativeResult): NativeResult {
  return result.operation === NativeOperation.MoveXy && result.result_code === TerminalCode.Ok
    ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result;
}
function expectReserved(env: Runtime, before: ReturnType<typeof views>) {
  const after = views(env), initial = parent(before.task);
  expect(after.task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: TitrationStage.Target,
    pending_unit_id: expect.any(String), vision_session_id: initial.vision_session_id, budget_nl: "575", used_steps: "0", reserved_steps: "0",
    transfer_progress: { stage: TransferStage.Move, selected_steps: "0", confirmed_steps: "0", pending_unit_id: expect.any(String) } } });
  expect(after.device.value.resources.X.position.knowledge).toBe(StateCertainty.Unknown);
  expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.device.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE);
  expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.inventories).toEqual(before.inventories);
  expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(after.task.value.snapshot).toEqual(before.task.value.snapshot);
}
const fault: NonNullable<MemoryJournalFiles["syncFault"]> = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
  message: "Injected titration target position fault.", write_outcome: WriteOutcome.Uncertain };
describe("滴定目标定位发送与重放", () => {
  it.each([false, true])("真实入口定位至Valve并整链重放，零选量及内容库存保持（已完整取液=%s）", async completed => {
    const env = await setup(completed), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), initial = parent(before.task);
      expect(initial.dependency_versions.sources).toHaveLength(completed ? 1 : 0); expect(initial.node_index).toBeGreaterThanOrEqual(2);
      await readyMove(env); await env.motion();
      if (env.current().device.value.resources.Z.resource_version === null) expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      await env.motion(); const after = views(env), target = ValidatedTaskDefinition.create(after.task)!.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 });
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: TitrationStage.Target, node_index: initial.node_index + 3,
        vision_session_id: initial.vision_session_id, budget_nl: "575", used_steps: "0", reserved_steps: "0", pending_unit_id: null,
        dose_epoch: null, active_segment: null, refill_request: null, refill_stage: null, final_review: null, endpoint: null, clean_progress: null,
        transfer_progress: { stage: TransferStage.Valve, selected_steps: "0", confirmed_steps: "0", pending_unit_id: null } },
        budgets: [{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }] });
      expect([after.device.value.resources.X.position.value, after.device.value.resources.Y.position.value, after.device.value.resources.Z.position.value]).toEqual([target.x_steps, target.y_steps, target.z_steps]);
      expect(parent(after.task).dependency_versions).toEqual(intakeDependencyVersions(after.device, initial.dependency_versions.sources));
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.device.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE);
      expect(after.inventories).toEqual(before.inventories); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(after.task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(after.task.value.snapshot).toEqual(before.task.value.snapshot);
      expect(submit.mock.calls.filter(([entry]) => entry.command.operation === NativeOperation.MoveXy)).toHaveLength(1);
      const records = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
      expect(records.filter(record => record.event_type === JournalEventType.TitrationLifecycleCommitted).map(record => record.payload.operation)).toEqual([
        TitrationLifecycleOperation.Inspect, ...(completed ? [TitrationLifecycleOperation.PrepareIntake] : []), TitrationLifecycleOperation.PrepareTarget,
      ]); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("非零Z缺版本从PrepareTarget锚点STATE Z，错误查询锚点拒绝后完整定位", async () => {
    const env = await setup(false, 11), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env), wrong = { ...env.queryRequest(), position_operation_id: randomUUID() }, invalidQuery = new TitrationTargetPositionQueryExecutor(env.options);
      expect(await invalidQuery.execute(wrong)).toMatchObject({ status: Status.Blocked, code: Code.RefreshNotDurable });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
      expect(await invalidQuery.execute(wrong)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); submit.mockClear();
      expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      expect(submit.mock.calls[0]![0].command).toEqual({ operation: NativeOperation.State, params: { resource: DeviceResource.Z } });
      expect(parent(env.current().task)).toMatchObject({ node_index: parent(before.task).node_index, transfer_progress: { stage: TransferStage.Lift } });
      await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      const needsZ = env.current().device.value.resources.Z.resource_version === null;
      if (needsZ) expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      await env.motion(); expect(submit.mock.calls.map(([entry]) => entry.command.operation)).toEqual([
        NativeOperation.State, NativeOperation.MoveZ, NativeOperation.State, NativeOperation.MoveXy, ...(needsZ ? [NativeOperation.State] : []), NativeOperation.MoveZ,
      ]);
      expect(parent(env.current().task)).toMatchObject({ transfer_progress: { stage: TransferStage.Valve } });
      expect(env.current().device.value.liquid_path).toEqual(before.device.value.liquid_path); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("错误version/node/vision与Source/IntakeLift/Add/Dropwise scope拒绝，预留同步前零发送", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      await readyMove(env); const before = views(env), submit = vi.spyOn(env.port, "submit"), request = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: parent(before.task).node_id } },
        { ...request, identity: { ...request.identity, vision_session_id: randomUUID() } }]) {
        expect(await env.position.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      }
      for (const actor of [new TitrationSourcePositionExecutor(env.options), new TitrationIntakeLiftExecutor(env.options),
        new AddTargetPositionExecutor(env.options), new DropwiseTargetPositionExecutor(env.options)]) {
        expect(await actor.execute(request)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      }
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = env.position.execute(request);
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Target did not reach sync: ${JSON.stringify(result)}`); })]);
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled();
      released.release(); expect((await pending).status).toBe(Status.Succeeded); expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s同步失败保持零预算及内容库存并阻塞", async failedPhase => {
    const env = await setup();
    try {
      await readyMove(env); const before = views(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) {
        expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled();
      } else { expectReserved(env, before); expect(submit).toHaveBeenCalledTimes(1); }
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
  it("合法Schema和hash篡改budget/session/selected/source依赖在私存及重放拒绝", async () => {
    const env = await setup(true), cases: { draft: SimulationPositionEffectDraft; bytes: Buffer; current: ReturnType<typeof views> }[] = [], failures: unknown[] = [];
    try {
      await readyMove(env);
      const actor = new TitrationTargetPositionExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          try {
            const checked = createValidator(SimulationPositionEffectDraftSchema)(candidate); if (!checked.valid) throw new Error("Position draft required.");
            for (const field of ["budget_nl", "vision_session_id", "selected_steps", "source_dependency"]) {
              const forged = structuredClone(checked.value), task = forged.changes[0].replacement;
              const progress = forged.payload.phase === EffectCommitPhase.Reserve ? task.value.inflight_unit?.next_progress : task.value.progress;
              if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Titration target next progress required.");
              if (field === "budget_nl") Reflect.set(progress, "budget_nl", "576");
              else if (field === "vision_session_id") Reflect.set(progress, "vision_session_id", randomUUID());
              else if (field === "selected_steps") Reflect.set(progress.transfer_progress, "selected_steps", "1");
              else Reflect.set(progress.dependency_versions.sources[0]!, "inventory_version", progress.dependency_versions.sources[0]!.inventory_version + 1);
              expect(createValidator(SimulationPositionEffectDraftSchema)(forged).valid).toBe(true);
              const current = views(env), bytes = Buffer.from(env.files.bytes);
              expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(env.current().task).toEqual(current.task);
              expect(env.current().device).toEqual(current.device); expect(views(env).inventories).toEqual(current.inventories); expect(env.files.bytes).toEqual(bytes);
              cases.push({ draft: forged, bytes, current });
            }
            return await env.writer.commit(candidate);
          } catch (error) { failures.push(error); throw error; }
        },
      } });
      const result = await actor.execute(env.request()); if (failures.length) throw failures[0];
      expect(result.status).toBe(Status.Succeeded); expect(cases).toHaveLength(8);
      for (const entry of cases) rejectReplay(env, entry.draft, entry.bytes, entry.current); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN保留原两级预留、零预算和可信内容库存并阻塞", async () => {
    const env = await setup();
    try {
      await readyMove(env); const before = views(env), actor = new TitrationTargetPositionExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal
          ? { ...evidence, observation: { ...evidence.observation, result: unknownMove(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket,
          terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownMove(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact }); expectReserved(env, before); replay(env);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 60000);
});
