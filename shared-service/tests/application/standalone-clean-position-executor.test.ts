import { describe, expect, it, vi } from "vitest";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { StandaloneCleanPositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionErrorCode } from "../../src/application/tasks/primitives/position-transition-support.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { standaloneCleanPositionRuntime as setup } from "../fixtures/standalone-clean-position-runtime.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
function views(env: Runtime) { return { ...env.current(), inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)) }; }
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2), current = views(env);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) { if (!inventory) throw new Error("Inventory required."); expect(source.readInventory(inventory.entity_id)).toEqual(inventory); }
}
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function unknownMotion(result: NativeResult): NativeResult { return result.operation === NativeOperation.MoveZ && result.result_code === TerminalCode.Ok
  ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected standalone clean failure.", write_outcome: WriteOutcome.Uncertain };
describe("独立清洗定位推进查询与派发", () => {
  it.each([false, true])("独立 Worker 从检查到取液阀前，零位移为 %s", async zero => {
    const env = await setup(true, zero), submit = vi.spyOn(env.port, "submit");
    try {
      const before = views(env);
      expect(await env.query.execute(env.queryRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      await env.advance();
      if (zero) await env.advance(); else await env.motion();
      expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      await env.motion(); expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded); await env.motion();
      const after = views(env), definition = ValidatedTaskDefinition.create(after.task); if (!definition) throw new Error("Fixed clean required.");
      const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: definition.snapshot.actions.standalone_clean.waste_id });
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { action: ActionType.Clean, stage: CleanStage.IntakeValve,
        node_id: fixtureId(331), node_index: 4, cycle_index: 0, cycle_count: 2, pending_unit_id: null } });
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, []));
      expect([after.device.value.resources.X.position.value, after.device.value.resources.Y.position.value, after.device.value.resources.Z.position.value])
        .toEqual([target.x_steps, target.y_steps, target.z_steps]);
      expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(after.inventories).toEqual(before.inventories);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(submit.mock.calls.map(([value]) => value.command.operation)).toEqual(zero
        ? [NativeOperation.State, NativeOperation.MoveXy, NativeOperation.State, NativeOperation.MoveZ]
        : [NativeOperation.MoveZ, NativeOperation.State, NativeOperation.MoveXy, NativeOperation.State, NativeOperation.MoveZ]);
      expect(await env.query.execute(env.queryRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(env.position.status().blocked).toBe(false); expect(env.query.status().blocked).toBe(false); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("Z 非零且版本缺失时，检查锚点先查询 Z 再实际抬针", async () => {
    const env = await setup(true, false, { missing_versions: true }), submit = vi.spyOn(env.port, "submit");
    try {
      await env.advance(); const before = views(env), progress = before.task.value.progress;
      if (progress?.action !== ActionType.Clean) throw new Error("Standalone clean required.");
      expect(progress).toMatchObject({ stage: CleanStage.Lift, node_index: 1, cycle_index: 0, cycle_count: 2 });
      expect(before.device.value.resources.Z).toMatchObject({ resource_version: null, position: { value: 100 } });
      expect((await env.query.execute(env.queryRequest())).status).toBe(Status.Succeeded);
      const queried = views(env), version = queried.device.value.resources.Z.resource_version;
      expect(version).not.toBeNull();
      expect(queried.task.value.progress).toEqual({ ...progress, dependency_versions: intakeDependencyVersions(queried.device, []) });
      expect(queried.task.value.budgets).toEqual(before.task.value.budgets);
      expect(queried.device.value.liquid_path).toEqual(before.device.value.liquid_path); expect(queried.inventories).toEqual(before.inventories);
      await env.motion();
      expect(submit.mock.calls.map(([value]) => value.command.operation)).toEqual([NativeOperation.State, NativeOperation.MoveZ]);
      expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.State, params: { resource: DeviceResource.Z } });
      expect(submit.mock.calls[1]?.[0].command).toMatchObject({ operation: NativeOperation.MoveZ, params: { dz: -100, z_version: version } });
      expect(env.current().task.value.progress).toMatchObject({ stage: CleanStage.Waste, node_index: 2 });
      expect(env.current().device.value.resources.Z.position.value).toBe(0); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("旧任务版本、错误节点及前置入口在发送前拒绝", async () => {
    const env = await setup(false), submit = vi.spyOn(env.port, "submit");
    try {
      await env.advance(); const input = env.request(), before = views(env), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...input, expected_task_version: 1 }, { ...input, identity: { ...input.identity, node_id: fixtureId(399) } }])
        expect(await env.position.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await new CleanPositionExecutor(env.options).execute(input)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(await env.query.execute({ ...env.queryRequest(), identity: { ...input.identity, node_id: fixtureId(399) } })).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(views(env)).toEqual(before); expect(env.files.bytes).toEqual(bytes); expect(submit).not.toHaveBeenCalled();
      expect(env.position.status().blocked).toBe(false); expect(env.query.status().blocked).toBe(false);
    } finally { await env.port.close(); }
  });
  it("预留刷盘前零发送，运动和纯推进共用忙碌状态", async () => {
    const env = await setup(false), entered = gate(), released = gate();
    try {
      await env.advance(); const before = views(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = env.position.execute(env.request());
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Reservation did not reach sync."); })]);
      expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled();
      expect(await env.position.advance(env.advanceRequest())).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.port.close(); }
  });
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败时保留对应状态", async failedPhase => {
    const env = await setup(false);
    try {
      await env.advance(); const before = views(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === failedPhase) env.files.syncFault = fault; };
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked,
        code: failedPhase === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failedPhase === EffectCommitPhase.Reserve) { expect(views(env)).toEqual(before); expect(submit).not.toHaveBeenCalled(); }
      else {
        expect(env.current().task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) },
          progress: { action: ActionType.Clean, stage: CleanStage.Lift, pending_unit_id: expect.any(String) } });
        expect(env.current().device.value.resources.Z.position.knowledge).toBe(StateCertainty.Unknown);
      }
      expect(await env.position.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  });
  it("UNKNOWN 原事实保存后保留独立父预留", async () => {
    const env = await setup(false);
    try {
      await env.advance(); const before = views(env), actor = new StandaloneCleanPositionExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal
          ? { ...evidence, observation: { ...evidence.observation, result: unknownMotion(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal
          ? { ...result, result: unknownMotion(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: WaterPositionErrorCode.InvalidFact });
      expect(env.current().task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: CleanStage.Lift, pending_unit_id: expect.any(String) } });
      expect(env.current().device.value.liquid_path).toEqual(before.device.value.liquid_path); replay(env);
    } finally { await env.port.close(); }
  });
  it("预留刷盘期间通信代次变化时保留预留且零发送", async () => {
    const env = await setup(false); let changed = false;
    try {
      await env.advance(); const submit = vi.fn(env.port.submit.bind(env.port)), actor = new StandaloneCleanPositionExecutor({ ...env.options, device: { ...env.port, submit,
        snapshot: () => ({ ...env.port.snapshot(), communication_generation: changed ? fixtureId(398) : env.port.snapshot().communication_generation }) } });
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) changed = true; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ReservationInvalidated });
      expect(submit).not.toHaveBeenCalled(); expect(env.current().task.value.inflight_unit).not.toBeNull(); replay(env);
    } finally { await env.port.close(); }
  });
});
