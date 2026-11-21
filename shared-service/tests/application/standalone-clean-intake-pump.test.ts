import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationIntakePumpDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationIntakePumpDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { cleanIntakeVolume } from "../../src/application/tasks/cleaning/clean-intake-preparation.js";
import { StandaloneCleanIntakePumpReservation } from "../../src/application/tasks/cleaning/standalone-clean-intake-pump-transition.js";
import { StandaloneCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { standaloneCleanIntakePumpPolicy } from "../../src/application/tasks/primitives/intake-pump-execution-policy.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus } from "../../src/ports/device.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";
import { createStandaloneCleanIntakePumpContext as fixture, standaloneCleanIntakePumpRuntime as setup } from "../fixtures/standalone-clean-intake-pump.js";

type Runtime = Awaited<ReturnType<typeof setup>>;
const valid = createValidator(SimulationIntakePumpDraftSchema), amount = { numerator: "1000000", denominator: "1" };
function stock(env: Runtime) { const inventory = env.writer.readInventory(env.current().task.value.snapshot.bindings.syringe_clean); if (!inventory || inventory.value.knowledge !== StateCertainty.Known) throw new Error("Known stock required."); return inventory; }
function replay(env: Runtime, bytes = env.files.bytes) {
  const source = new SimulationJournalReplay(2), current = env.current();
  for (const line of bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id)); return source;
}
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
function unknownPump(result: NativeResult): NativeResult { return result.operation === NativeOperation.PumpMove && result.result_code === TerminalCode.Ok
  ? { ...result, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } : result; }
describe("独立清洗首次取液三实体提交", () => {
  it("独立脉冲与方向、原有占用及保存期限", () => {
    const input = fixture(), source_id = input.task.value.snapshot.bindings.syringe_clean;
    input.inventories = input.inventories.map(inventory => inventory.value.source_id === source_id
      ? { ...inventory, value: { ...inventory.value, reserved: { numerator: "3", denominator: "7" } } } : inventory);
    const before = structuredClone(input), reservation = StandaloneCleanIntakePumpReservation.create(input);
    expect(standaloneCleanIntakePumpPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.PumpMove, params: { delta_steps: 40000, speed_raw: 1300 } });
    expect(reservation.unit.next_progress).toMatchObject({ stage: CleanStage.Settle, deadline_at: null, node_index: 2, pending_unit_id: null });
    const changes = reservation.reservation.changes, inventory = changes[2].replacement;
    expect(changes[0].replacement.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: CleanStage.Aspirate, pending_unit_id: binding.unit_id } });
    expect(inventory.value.reserved).toEqual(cleanIntakeVolume({ numerator: "3", denominator: "7" }, amount, 1));
    const result = reservation.settle({ task: changes[0].replacement, device: changes[1].replacement, inventory, now_ms: 3000 }, binding, saved(reservation), fixtureId(520));
    expect(result.changes[0].replacement.value.progress).toMatchObject({ stage: CleanStage.Settle, deadline_at: new Date(3073).toISOString(), cycle_index: 0, cycle_count: 2, pending_unit_id: null });
    expect(result.changes[1].replacement.value.liquid_path.syringe_contents.value).toMatchObject({ volume_nl: amount, source_id });
    expect(result.changes[2].replacement.value.reserved).toEqual({ numerator: "3", denominator: "7" }); expect(input).toEqual(before);
    const reversed = structuredClone(input); Reflect.set(reversed.task.value.snapshot.resource_profiles.SYRINGE, "direction", -1); Reflect.set(reversed.task.value.snapshot.resource_profiles.SYRINGE, "min_position", -40000);
    expect(StandaloneCleanIntakePumpReservation.create(reversed).unit.command.params.delta_steps).toBe(-40000);
  });
  it("错误阀路、库存不足和旧依赖拒绝准备", () => {
    for (const mutate of [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 500),
      (input: ReturnType<typeof fixture>) => { const inventory = input.inventories.find(value => value.value.source_id === input.task.value.snapshot.bindings.syringe_clean)!; Reflect.set(inventory.value, "remaining", { numerator: "1", denominator: "1" }); },
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path, "version", 999)]) {
      const input = structuredClone(fixture()); mutate(input); expect(() => StandaloneCleanIntakePumpReservation.create(input)).toThrow();
    }
  });
  it("实际 Worker 取液精确记账并保持原期限完整重放", async () => {
    const env = await setup();
    try {
      const before = env.current(), inventory = stock(env), submit = vi.spyOn(env.port, "submit");
      expect((await env.pump.execute(env.pumpRequest())).status).toBe(Status.Succeeded);
      const after = env.current(), progress = after.task.value.progress;
      expect(progress).toMatchObject({ action: ActionType.Clean, stage: CleanStage.Settle, node_index: 6, cycle_index: 0, cycle_count: 2, pending_unit_id: null });
      if (progress?.action !== ActionType.Clean || progress.deadline_at === null) throw new Error("Deadline required.");
      expect(Date.parse(progress.deadline_at)).toBe(Date.parse(after.task.value.updated_at) + 73);
      expect(stock(env).value.remaining).toEqual(cleanIntakeVolume(inventory.value.remaining!, amount, -1)); expect(stock(env).value.reserved).toEqual(inventory.value.reserved);
      expect(progress.dependency_versions.sources[0]).toMatchObject({ inventory_id: inventory.entity_id, inventory_version: stock(env).version });
      expect(after.device.value.liquid_path.syringe_contents.value).toMatchObject({ volume_nl: amount, source_id: inventory.value.source_id });
      expect(after.device.value.liquid_path.last_completed_action).toEqual(before.device.value.liquid_path.last_completed_action); expect(after.device.value.liquid_path.skip_basis).toBeNull();
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device.value.resources.X).toEqual(before.device.value.resources.X);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.PumpMove, params: { delta_steps: 40000, speed_raw: 1300 } });
      replay(env); expect(await env.pump.execute(env.pumpRequest())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
    } finally { await env.port.close(); }
  }, 60000);
  it("私存拒绝结算期限与内容篡改后仍可发布原候选", async () => {
    const env = await setup(); let rejected = 0;
    try {
      const actor = new StandaloneCleanIntakePumpExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = valid(candidate); if (!checked.valid) throw new Error("Intake draft required.");
          if (checked.value.payload.phase === EffectCommitPhase.Settle) {
            for (const changeContent of [false, true]) {
              const forged = structuredClone(checked.value), progress = forged.changes[0].replacement.value.progress;
              if (changeContent) Reflect.set(forged.changes[1].replacement.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" });
              else Reflect.set(progress!, "deadline_at", new Date(0).toISOString());
              const bytes = Buffer.from(env.files.bytes); expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(env.files.bytes).toEqual(bytes); rejected++;
            }
          }
          return env.writer.commit(candidate);
        } } });
      expect((await actor.execute(env.pumpRequest())).status).toBe(Status.Succeeded); expect(rejected).toBe(2); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
  it("预留刷盘前零发送且三实体旧值可见", async () => {
    const env = await setup(), entered = gate(), released = gate();
    try {
      const before = env.current(), inventory = stock(env), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const pending = env.pump.execute(env.pumpRequest()); await Promise.race([entered.promise, pending.then(() => { throw new Error("Missing sync."); })]);
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device); expect(stock(env)).toEqual(inventory); expect(submit).not.toHaveBeenCalled();
      released.release(); expect((await pending).status).toBe(Status.Succeeded);
    } finally { released.release(); await env.port.close(); }
  }, 60000);
  it("结算同步失败保留原在途及库存占用，恢复后拒绝旧候选", async () => {
    const env = await setup(); let captured: SimulationIntakePumpDraft | undefined, durablePrefix = Buffer.alloc(0);
    try {
      const original = env.writer.commit.bind(env.writer); vi.spyOn(env.writer, "commit").mockImplementation(async draft => {
        const checked = valid(draft); if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) { captured = checked.value; durablePrefix = Buffer.from(env.files.bytes); }
        return original(draft);
      });
      const inventory = stock(env); env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Settle) env.files.syncFault = { operation: "sync", phase: "flush", code: "injected", platform_code: null,
        message: "Injected intake settlement failure.", write_outcome: WriteOutcome.Uncertain }; };
      expect(await env.pump.execute(env.pumpRequest())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable });
      const task = env.current().task; expect(task.value.inflight_unit).not.toBeNull(); expect(stock(env).value.reserved).toEqual(cleanIntakeVolume(inventory.value.reserved, amount, 1));
      const source = replay(env, durablePrefix), files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0,
        last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: randomUUID(), segment_id: randomUUID(), enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
      expect((await writer.commitRecovery({ recovery_event_id: randomUUID(), commit_id: randomUUID(), operation_id: randomUUID(), now_ms: Date.now() })).status).toBe(WriteStatus.Durable);
      expect(writer.readTask(task.entity_id)?.value.status).toBe(TaskStatus.Interrupted);
      expect(writer.readInventory(inventory.entity_id)?.value.reserved).toEqual(stock(env).value.reserved);
      expect(writer.readInventory(inventory.entity_id)?.value.unresolved_effects.length).toBeGreaterThan(0);
      if (!captured) throw new Error("Captured settlement required."); expect((await writer.commit(captured)).status).toBe(WriteStatus.Rejected);
    } finally { await env.port.close(); }
  }, 60000);
  it("UNKNOWN 事实保存后保持库存占用和原阶段", async () => {
    const env = await setup();
    try {
      const actor = new StandaloneCleanIntakePumpExecutor({ ...env.options, device: {
        snapshot: env.port.snapshot.bind(env.port), synchronize: env.port.synchronize.bind(env.port), withdraw: env.port.withdraw.bind(env.port), close: env.port.close.bind(env.port),
        observe(listener) { return env.port.observe(evidence => listener(evidence.observation.kind === ObservationKind.Terminal ? { ...evidence, observation: { ...evidence.observation, result: unknownPump(evidence.observation.result) } } : evidence)); },
        submit(descriptor) { const ticket = env.port.submit(descriptor); return { ...ticket, terminal: ticket.terminal.then(result => result.status === DeviceTicketStatus.Terminal ? { ...result, result: unknownPump(result.result) } : result) }; },
      } });
      expect(await actor.execute(env.pumpRequest())).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact });
      expect(env.current().task.value.progress).toMatchObject({ stage: CleanStage.Aspirate, pending_unit_id: expect.any(String) });
      expect(stock(env).value.reserved).toEqual(amount); replay(env);
    } finally { await env.port.close(); }
  }, 60000);
});
