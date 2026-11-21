import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationValveEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { StandaloneCleanIntakeValveReservation } from "../../src/application/tasks/cleaning/standalone-clean-intake-valve-transition.js";
import { StandaloneCleanIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { standaloneCleanIntakeValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { ValveContextErrorCode } from "../../src/application/actions/valve-context-support.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";
import { createStandaloneCleanIntakeValveContext as fixture, standaloneCleanIntakeValveRuntime as setup } from "../fixtures/standalone-clean-intake-valve.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const validate = createValidator(SimulationValveEffectDraftSchema);
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2), current = env.current();
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
}
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function unknownValve(result: NativeResult): NativeResult { return result.operation === NativeOperation.Valve && result.result_code === TerminalCode.Ok
  ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result; }
describe("独立清洗首次取液阀", () => {
  it("独立参数构造单层预留，完整成功进入 Aspirate", () => {
    const input = fixture(), before = structuredClone(input), reservation = StandaloneCleanIntakeValveReservation.create(input);
    expect(standaloneCleanIntakeValvePolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.Valve, params: { pulse_width_us: 850, settle_ms: 37 } });
    expect(input.task.value.snapshot.actions.pre_clean.intake_us).not.toBe(850); expect(input.task.value.snapshot.actions.post_clean.intake_us).not.toBe(850);
    const [task, device] = reservation.reservation.changes;
    expect(task.replacement.value).toMatchObject({ inflight_unit: reservation.unit, progress: { action: ActionType.Clean, stage: CleanStage.IntakeValve,
      pending_unit_id: reservation.unit.unit_id, cycle_index: 0, cycle_count: 2 } });
    expect(device.replacement.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
    const result = reservation.settle({ task: task.replacement, device: device.replacement, now_ms: 1500 }, binding, saved(reservation), fixtureId(410));
    const settled = result.changes[0].replacement, projected = result.changes[1].replacement;
    expect(settled.value).toMatchObject({ inflight_unit: null, progress: { stage: CleanStage.Aspirate, node_index: 1, pending_unit_id: null, cycle_count: 2 } });
    expect(settled.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(projected, []));
    expect(projected.value.liquid_path.valve.output_us.value).toBe(850);
    expect(projected.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(projected.value.resources).toEqual(input.device.value.resources); expect(settled.value.budgets).toEqual(input.task.value.budgets); expect(input).toEqual(before);
  });
  it("非空针筒、失配位置、停止和依赖阻止准备", () => {
    for (const mutate of [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1000" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.X.position, "value", 0),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path, "version", 99)]) {
      const input = structuredClone(fixture()); mutate(input); expect(() => StandaloneCleanIntakeValveReservation.create(input)).toThrow();
    }
    expect(() => StandaloneCleanIntakeValveReservation.create(fixture(CleanStage.Lift))).toThrow();
  });
  it("输出、旧版本、稳定时长和未知结果拒绝结算", () => {
    const input = fixture(), reservation = StandaloneCleanIntakeValveReservation.create(input), [task, device] = reservation.reservation.changes;
    for (const field of ["applied_us", "valve_version", "settle_elapsed_ms"] as const) {
      const good = saved(reservation), observation = good.fact.observation;
      if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || observation.result.result_code !== TerminalCode.Ok) throw new Error("Valve success required.");
      Reflect.set(observation.result.payload, field, field === "applied_us" ? 851 : field === "valve_version" ? reservation.unit.command.params.valve_version : 36);
      expect(() => reservation.settle({ task: task.replacement, device: device.replacement, now_ms: 1500 }, binding, good, fixtureId(410))).toThrow();
    }
    const bad = saved(reservation); if (bad.fact.observation.kind !== ObservationKind.Terminal) throw new Error("Terminal required.");
    Reflect.set(bad.fact.observation.result, "result_code", TerminalCode.Unknown);
    expect(() => reservation.settle({ task: task.replacement, device: device.replacement, now_ms: 1500 }, binding, bad, fixtureId(410))).toThrow();
  });
  it("独立 Worker 从检查定位到实际切阀并完整重放", async () => {
    const env = await setup(), before = env.current(), inventories = env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id));
    try {
      const submit = vi.spyOn(env.port, "submit"), request = env.valveRequest();
      expect((await env.valve.execute(request)).status).toBe(Status.Succeeded);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.Valve, params: { pulse_width_us: 850, settle_ms: 37 } });
      const after = env.current(); expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { stage: CleanStage.Aspirate,
        node_index: 5, node_id: fixtureId(331), pending_unit_id: null, cycle_index: 0, cycle_count: 2 } });
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, []));
      expect(after.device.value.liquid_path.valve.output_us.value).toBe(850);
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id))).toEqual(inventories);
      expect(await env.valve.execute(env.valveRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState }); expect(env.valve.status().blocked).toBe(false); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("私存拒绝两阶段下一进度篡改后仍可提交原候选", async () => {
    const env = await setup(); let rejected = 0;
    try {
      const actor = new StandaloneCleanIntakeValveExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = validate(candidate); if (!checked.valid) throw new Error("Valve draft required.");
          const forged = structuredClone(checked.value), task = forged.changes[0].replacement.value;
          const next = forged.payload.phase === EffectCommitPhase.Reserve ? task.inflight_unit?.next_progress : task.progress;
          if (next?.action !== ActionType.Clean) throw new Error("Standalone progress required.");
          Reflect.set(next, "stage", CleanStage.DispenseValve);
          expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); rejected++;
          return env.writer.commit(candidate);
        },
      } });
      expect((await actor.execute(env.valveRequest())).status).toBe(Status.Succeeded); expect(rejected).toBe(2); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留刷盘前零发送，旧任务版本和节点普通拒绝", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      const request = env.valveRequest(), submit = vi.spyOn(env.port, "submit");
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: fixtureId(499) } }])
        expect(await env.valve.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = env.valve.execute(request); await Promise.race([entered.promise, pending.then(() => { throw new Error("Valve did not reach sync."); })]);
      expect(submit).not.toHaveBeenCalled(); released.release(); expect((await pending).status).toBe(Status.Succeeded); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it.each([EffectCommitPhase.Reserve, EffectCommitPhase.Settle])("%s 同步失败保留旧值或原阀预留", async failed => {
    const env = await setup();
    try {
      const before = env.current(), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === failed) env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected standalone valve failure.", write_outcome: WriteOutcome.Uncertain }; };
      expect(await env.valve.execute(env.valveRequest())).toMatchObject({ status: Status.Blocked, code: failed === EffectCommitPhase.Reserve ? Code.ReserveNotDurable : Code.SettleNotDurable });
      if (failed === EffectCommitPhase.Reserve) { expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(submit).not.toHaveBeenCalled(); }
      else expect(env.current().task.value).toMatchObject({ inflight_unit: { operation_id: expect.any(String) }, progress: { stage: CleanStage.IntakeValve, pending_unit_id: expect.any(String) } });
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 原事实保存后保留阀预留", async () => {
    const env = await setup();
    try {
      const actor = new StandaloneCleanIntakeValveExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal
          ? { ...evidence, observation: { ...evidence.observation, result: unknownValve(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownValve(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.valveRequest())).toMatchObject({ status: Status.Blocked, code: ValveContextErrorCode.InvalidFact });
      expect(env.current().task.value.inflight_unit).not.toBeNull(); expect(env.current().device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
});
