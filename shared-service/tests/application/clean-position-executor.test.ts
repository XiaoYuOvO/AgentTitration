import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { ObservationKind, WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { CleanPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createCleanPositionContext } from "../fixtures/clean-position.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

async function setup(worker = false, zero = false) {
  let seed = createCleanPositionContext();
  if (zero) {
    const progress = seed.task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed) throw new Error("Active add required.");
    const device = { ...seed.device, value: { ...seed.device.value, platform_version: null,
      resources: { ...seed.device.value.resources, Z: { ...seed.device.value.resources.Z, resource_version: null } } } };
    seed = { ...seed, device, task: { ...seed.task, value: { ...seed.task.value, progress: { ...progress, dependency_versions: intakeDependencyVersions(device, []) } } } };
  }
  const env = await waterPositionRuntime(worker, zero ? { z: 0, missing_versions: true } : {}, seed);
  const position = new CleanPositionExecutor(env.options), query = new CleanPositionQueryExecutor(env.options);
  let anchor = { position_operation_id: "", position_commit_id: "" };
  function cursor() {
    const task = env.current().task, progress = task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Active pre-clean required.");
    return { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.clean_progress.node_id } };
  }
  const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
  const queryRequest = () => ({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} });
  async function advance() {
    const request = { ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} };
    expect((await position.advance(request)).status).toBe(Status.Succeeded);
    anchor = { position_operation_id: request.operation_id, position_commit_id: request.commit_id };
  }
  async function motion() {
    const input = request(); expect((await position.execute(input)).status).toBe(Status.Succeeded);
    anchor = { position_operation_id: input.execution_identity.operation_id, position_commit_id: input.settle_commit_id };
  }
  return { ...env, position, query, request, queryRequest, advance, motion };
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2), current = env.current();
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

describe("前置清洗定位发送执行器", () => {
  it("独立模拟 Pico Worker 串联检查、抬针、平台查询、废液位平移、Z 查询及下针", async () => {
    const env = await setup(true), submit = vi.spyOn(env.port, "submit");
    try {
      await env.advance(); expect(submit).not.toHaveBeenCalled();
      expect(env.current().task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.Lift } });
      await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      await env.motion(); const current = env.current(), progress = current.task.value.progress;
      expect(progress).toMatchObject({ clean_progress: { stage: CleanStage.IntakeValve, cycle_index: 0, cycle_count: 1, pending_unit_id: null }, pending_unit_id: null });
      expect(progress?.dependency_versions).toEqual(intakeDependencyVersions(current.device, []));
      expect(current.task.value.inflight_unit).toBeNull(); expect(current.task.value.budgets).toEqual(env.input.task.value.budgets);
      expect(current.device.value.liquid_path).toEqual(env.input.device.value.liquid_path); expect(submit).toHaveBeenCalledTimes(5); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("已到安全高度的零位移推进建立查询锚点，查询后继续平移和下针", async () => {
    const env = await setup(false, true), submit = vi.spyOn(env.port, "submit");
    try {
      await env.advance(); await env.advance(); expect(submit).not.toHaveBeenCalled();
      expect(env.current().task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.Waste } });
      expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      const current = env.current(); expect(current.task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.IntakeValve } });
      expect(current.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(current.device, [])); expect(submit).toHaveBeenCalledTimes(4); replay(env);
    } finally { await env.port.close(); }
  });
  it("旧版本、父节点代替子节点及旧查询请求均在发送前拒绝", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      await env.advance(); const input = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...input, expected_task_version: 1 }, { ...input, identity: { ...input.identity, node_id: fixtureId(202) } }])
        expect(await env.position.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.query.execute({ ...env.queryRequest(), identity: { ...input.identity, node_id: fixtureId(202) } })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled(); expect(env.position.status().blocked).toBe(false);
    } finally { await env.port.close(); }
  });
  it("非首循环在准备阶段普通拒绝，实例保持可用", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit");
    try {
      await env.advance(); const current = env.current(), progress = current.task.value.progress;
      if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required.");
      const invalid = { ...current.task, value: { ...current.task.value, progress: { ...progress, clean_progress: { ...progress.clean_progress, cycle_index: 1 } } } };
      const actor = new CleanPositionExecutor({ ...env.options, store: { ...env.options.store,
        readTask: () => invalid, readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled();
    } finally { await env.port.close(); }
  });
  it("预留同步前不发送，execute 与 advance 共用忙碌状态", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"), entered = gate(), released = gate();
    try {
      await env.advance(); const input = env.request();
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = env.position.execute(input); await Promise.race([entered.promise, pending.then(() => { throw new Error("Reservation did not reach synchronization."); })]);
      expect(submit).not.toHaveBeenCalled();
      expect(await env.position.advance({ ...env.queryRequest() })).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      Reflect.set(input.identity, "node_id", fixtureId(2999)); released.release(); expect((await pending).status).toBe(Status.Succeeded);
      expect(submit).toHaveBeenCalledTimes(1); replay(env);
    } finally { released.release(); await env.port.close(); }
  });
  it("登记写入失败后原终态进入故障缓冲，原预留保持", async () => {
    const env = await setup();
    try {
      await env.advance(); const actor = new CleanPositionExecutor({ ...env.options, recorder: {
        recordRegistered(...args) { env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
          message: "Injected registration failure.", write_outcome: WriteOutcome.Uncertain }; return env.policy.recordRegistered(...args); },
        recordObservation: env.policy.recordObservation.bind(env.policy),
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.RegistrationNotDurable });
      expect(env.policy.unpersistedEvidence().some(item => "event_type" in item && item.event_type === JournalEventType.DeviceObservation
        && item.payload.observation.kind === ObservationKind.Terminal)).toBe(true);
      expect(env.current().task.value.inflight_unit).not.toBeNull();
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  });
  it("预留期间通信代次变化，保留预留且不派发", async () => {
    const env = await setup(), submit = vi.fn(env.port.submit.bind(env.port)); let changed = false;
    try {
      await env.advance(); const actor = new CleanPositionExecutor({ ...env.options, device: { ...env.port, submit,
        snapshot: () => ({ ...env.port.snapshot(), communication_generation: changed ? fixtureId(2999) : env.port.snapshot().communication_generation }) } });
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) changed = true; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ReservationInvalidated });
      expect(submit).not.toHaveBeenCalled(); expect(env.current().task.value.inflight_unit).not.toBeNull(); replay(env);
    } finally { await env.port.close(); }
  });
  it("成功终态后的结算同步失败保留完整预留", async () => {
    const env = await setup();
    try {
      await env.advance(); env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Settle) env.files.syncFault = {
        operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected settlement failure.", write_outcome: WriteOutcome.Uncertain }; };
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable });
      expect(env.current().task.value.inflight_unit).not.toBeNull(); expect(env.current().device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  });
});
