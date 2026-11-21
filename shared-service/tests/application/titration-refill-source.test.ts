import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationIntakePumpDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationIntakePumpDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { RefillRequestPhase, RefillStage } from "../../../contracts/src/titration-progress.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { TitrationIntakeLiftContext } from "../../src/application/actions/titration-intake-lift.js";
import { TitrationIntakeValveContext } from "../../src/application/actions/titration-intake-valve-context.js";
import { TitrationSourcePositionContext } from "../../src/application/actions/titration-source-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { TitrationIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { TitrationIntakePumpContext } from "../../src/application/tasks/titration/titration-intake-pump-context.js";
import { TitrationIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { titrationIntakePumpPolicy } from "../../src/application/tasks/primitives/intake-pump-execution-policy.js";
import { TitrationIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { TitrationSourcePositionExecutor, TitrationSourcePositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus as PositionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPumpExecutionStatus as PumpStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { WaterValveExecutionStatus as ValveStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { refillWriteInput, titrationRefillRuntime } from "../fixtures/titration-refill-runtime.js";
import { replayVisionObservation, visionObservationGate, visionObservationViews } from "../fixtures/vision-ready-observation.js";

type Runtime = Awaited<ReturnType<typeof titrationRefillRuntime>>;
type Views = ReturnType<typeof visionObservationViews>;
type Prefix = Readonly<{ bytes: Buffer; current: Views }>;
let runtime: Runtime;
const prefixes = new Map<TransferStage, Prefix>();
let reservedPump: Prefix | undefined;
let pumpSettlement: SimulationIntakePumpDraft | undefined;

function parent(task: Views["task"]) {
  const progress = task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Actual refill transfer required.");
  return progress;
}
function cursor(env: Runtime) {
  const task = env.current().task, progress = parent(task);
  return { task_id: task.entity_id, expected_task_version: task.value.task_version, identity: {
    action_id: progress.action_id, action_index: progress.action_index, node_id: progress.transfer_progress!.node_id,
    vision_session_id: progress.vision_session_id,
  } };
}
function executionRequest(env: Runtime) {
  return { ...cursor(env), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
    reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} };
}
function capture(env: Runtime): Prefix { return { bytes: Buffer.from(env.files.bytes), current: visionObservationViews(env) }; }
function saved(stage: TransferStage): Prefix {
  const prefix = prefixes.get(stage);
  if (!prefix) throw new Error(`Real refill ${stage} prefix required.`);
  return prefix;
}
function inventories(prefix: Prefix) {
  return prefix.current.inventories.map(inventory => {
    if (!inventory) throw new Error("Actual refill inventory required.");
    return inventory;
  });
}
function input(prefix: Prefix) {
  return { task: prefix.current.task, device: prefix.current.device, inventories: inventories(prefix),
    now_ms: Math.max(Date.now(), Date.parse(prefix.current.task.value.updated_at)),
    execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() } };
}
function expectReplay(env: Runtime, prefix = capture(env)) {
  const source = replayVisionObservation(env, prefix.bytes, 1), current = prefix.current;
  expect(source.readTask(current.task.entity_id)).toEqual(current.task);
  expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of inventories(prefix)) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
  expect(source.readTitrationRefill(env.request.request_id)).toEqual(env.writer.readTitrationRefill(env.request.request_id));
  expect(source.readTitrationSegment(env.seed.first_input.request.request_id)).toEqual(env.writer.readTitrationSegment(env.seed.first_input.request.request_id));
  expect(source.readLatestVisionWindow(current.task.entity_id)).toEqual(env.window);
  return source;
}
const refillStages: Readonly<Record<TransferStage, RefillStage>> = {
  [TransferStage.Lift]: RefillStage.Lift, [TransferStage.Move]: RefillStage.Source,
  [TransferStage.Lower]: RefillStage.LowerSource, [TransferStage.Valve]: RefillStage.IntakeValve,
  [TransferStage.Pump]: RefillStage.Aspirate, [TransferStage.LiftAfter]: RefillStage.LiftAfter,
  [TransferStage.Done]: RefillStage.LiftAfter,
};
function expectRefill(env: Runtime, stage: TransferStage, baseline: Views) {
  const current = visionObservationViews(env), initial = parent(baseline.task), progress = parent(current.task);
  expect(progress).toMatchObject({ stage: TitrationStage.Refill, refill_stage: refillStages[stage], completed: false,
    budget_nl: "575", used_steps: "4", reserved_steps: "0", vision_session_id: initial.vision_session_id,
    dose_epoch: null, active_segment: null, final_review: null, endpoint: null, clean_progress: null, pending_unit_id: null,
    refill_request: { request_id: env.request.request_id, logical_operation_id: env.request.logical_operation_id,
      dose_epoch: env.request.dose_epoch, phase: RefillRequestPhase.Refilling },
    transfer_progress: { stage, selected_steps: "199904", confirmed_steps: stage === TransferStage.LiftAfter || stage === TransferStage.Done ? "199904" : "0", pending_unit_id: null } });
  expect(current.task.value.inflight_unit).toBeNull();
  expect(current.task.value.budgets).toEqual(baseline.task.value.budgets);
  expect(current.task.value.acceptance_resources).toEqual(baseline.task.value.acceptance_resources);
  expect(current.task.value.snapshot).toEqual(baseline.task.value.snapshot);
  expect(progress.dependency_versions).toEqual(intakeDependencyVersions(current.device, progress.dependency_versions.sources));
  expect(env.writer.readTitrationRefill(env.request.request_id)).toMatchObject({ segment_accepted: false });
  expect(env.writer.readTitrationSegment(env.request.request_id)).toBeNull();
  prefixes.set(stage, capture(env));
}

describe("滴定补取来源机械链", () => {
  beforeAll(async () => { runtime = await titrationRefillRuntime(); }, 120000);
  afterAll(async () => { if (runtime) { runtime.files.beforeSync = null; runtime.session.release(runtime.binding_id); await runtime.port.close(); } });

  it("真实100nl后补取全链含新鲜查询，预留sync前零发送，最终只扣4997600nl并整链重放", async () => {
    const env = runtime, baseline = visionObservationViews(env), identity = refillWriteInput(env);
    const firstSegment = env.writer.readTitrationSegment(env.seed.first_input.request.request_id);
    expect(firstSegment).not.toBeNull();
    expect(baseline.task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "4", reserved_steps: "0" }]);
    expect(baseline.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known,
      value: { volume_nl: { numerator: "801", denominator: "2" } } });
    expect(baseline.device.value.resources.SYRINGE.position.value).toBe(96);
    expect((await env.writer.startTitrationRefill(env.session, env.binding_id, identity)).status).toBe(WriteStatus.Durable);
    const history = env.writer.readTitrationRefill(env.request.request_id);
    expect(history).toMatchObject({ segment_accepted: false, commit: { commit_id: identity.commit_id,
      correlation: { operation_id: identity.operation_id }, payload: { transfer_node_id: identity.transfer_node_id } } });
    expectRefill(env, TransferStage.Lift, baseline);
    expect(visionObservationViews(env).inventories).toEqual(baseline.inventories);
    const position = new TitrationSourcePositionExecutor({ ...env.options, store: env.writer }), query = new TitrationSourcePositionQueryExecutor({ ...env.options, store: env.writer });
    const submit = vi.spyOn(env.port, "submit");
    let anchor = { position_operation_id: identity.operation_id, position_commit_id: identity.commit_id }, queryCount = 0;
    try {
      for (const stage of [TransferStage.Lift, TransferStage.Move, TransferStage.Lower] as const) {
        await env.command({ operation: NativeOperation.Ping, params: {} });
        const current = env.current(), missing = stage === TransferStage.Move ? current.device.value.platform_version === null
          : current.device.value.resources.Z.resource_version === null;
        if (missing) {
          const request = { ...cursor(env), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} };
          expect((await query.execute(request)).status).toBe(PositionStatus.Succeeded);
          const records = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
          const intent = records.find(record => record.event_type === JournalEventType.SendIntent && record.correlation.operation_id === request.operation_id);
          expect(intent).toMatchObject({ payload: { reservation_commit_ids: [anchor.position_commit_id] } });
          const refreshed = records.find(record => record.event_type === JournalEventType.TaskPositionRefreshed && record.payload.commit_id === request.commit_id);
          expect(refreshed).toMatchObject({ payload: { ...anchor } });
          queryCount += 1;
        }
        const before = parent(env.current().task), decision = TitrationSourcePositionContext.create(env.current()).decide();
        if (decision.kind === TransferPositionDecisionKind.Advance) {
          const request = { ...cursor(env), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} };
          expect((await position.advance(request)).status).toBe(PositionStatus.Succeeded);
          anchor = { position_operation_id: request.operation_id, position_commit_id: request.commit_id };
        } else {
          const request = executionRequest(env);
          expect((await position.execute(request)).status).toBe(PositionStatus.Succeeded);
          anchor = { position_operation_id: request.execution_identity.operation_id, position_commit_id: request.settle_commit_id };
        }
        expect(parent(env.current().task).node_index).toBe(before.node_index + 1);
        const next = { [TransferStage.Lift]: TransferStage.Move, [TransferStage.Move]: TransferStage.Lower, [TransferStage.Lower]: TransferStage.Valve }[stage];
        expectRefill(env, next, baseline);
        expect(visionObservationViews(env).inventories).toEqual(baseline.inventories);
        expect(env.current().device.value.liquid_path).toEqual(baseline.device.value.liquid_path);
      }
      expect(queryCount).toBeGreaterThan(0);
      await env.command({ operation: NativeOperation.Ping, params: {} });
      const valveBefore = parent(env.current().task);
      expect((await new TitrationIntakeValveExecutor({ ...env.options, store: env.writer }).execute(executionRequest(env))).status).toBe(ValveStatus.Succeeded);
      expect(parent(env.current().task).node_index).toBe(valveBefore.node_index + 1);
      expectRefill(env, TransferStage.Pump, baseline);
      expect(visionObservationViews(env).inventories).toEqual(baseline.inventories);
      await env.command({ operation: NativeOperation.Ping, params: {} });
      const beforePump = capture(env), request = executionRequest(env), entered = visionObservationGate(), released = visionObservationGate();
      const pump = new TitrationIntakePumpExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(candidate) {
          const checked = createValidator(SimulationIntakePumpDraftSchema)(candidate);
          if (!checked.valid) throw new Error("Actual refill pump draft required.");
          if (checked.value.payload.phase === EffectCommitPhase.Settle) pumpSettlement = checked.value;
          const result = await env.writer.commit(candidate);
          if (checked.value.payload.phase === EffectCommitPhase.Reserve && result.status === WriteStatus.Durable) reservedPump = capture(env);
          return result;
        },
      } });
      env.files.beforeSync = async () => {
        const record = JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!);
        if (record.payload.commit_id === request.reserve_commit_id) { entered.release(); await released.promise; }
      };
      submit.mockClear();
      const pending = pump.execute(request);
      try {
        await Promise.race([entered.promise, pending.then(result => { throw new Error(`Refill reserve missed sync: ${JSON.stringify(result)}`); })]);
        expect(visionObservationViews(env)).toEqual(beforePump.current);
        expect(submit).not.toHaveBeenCalled();
        released.release();
        expect((await pending).status).toBe(PumpStatus.Succeeded);
      } finally { released.release(); await pending; env.files.beforeSync = null; }
      expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]![0].command).toMatchObject({ operation: NativeOperation.PumpMove, params: { delta_steps: 199904 } });
      expect(parent(env.current().task).node_index).toBe(parent(beforePump.current.task).node_index + 1);
      expectRefill(env, TransferStage.LiftAfter, baseline);
      const pumped = capture(env), dependency = parent(pumped.current.task).dependency_versions.sources[0]!;
      const stockBefore = inventories(beforePump).find(value => value.entity_id === dependency.inventory_id)!;
      const stockAfter = inventories(pumped).find(value => value.entity_id === dependency.inventory_id)!;
      if (stockBefore.value.knowledge !== StateCertainty.Known || stockAfter.value.knowledge !== StateCertainty.Known) throw new Error("Known settled refill inventory required.");
      const remaining = stockBefore.value.remaining;
      expect(stockAfter.value.remaining).toEqual({ numerator: (BigInt(remaining.numerator) - 4997600n * BigInt(remaining.denominator)).toString(), denominator: remaining.denominator });
      expect(stockAfter.value.reserved).toEqual(stockBefore.value.reserved);
      expect(dependency.inventory_version).toBe(stockAfter.version);
      for (const inventory of inventories(beforePump).filter(value => value.entity_id !== stockAfter.entity_id))
        expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
      expect(env.current().device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known,
        value: { volume_nl: { numerator: "9996001", denominator: "2" }, source_id: stockAfter.value.source_id, batch_id: stockAfter.value.batch_id } });
      await env.command({ operation: NativeOperation.Ping, params: {} });
      const liftBefore = parent(env.current().task);
      expect((await new TitrationIntakeLiftExecutor({ ...env.options, store: env.writer }).execute(executionRequest(env))).status).toBe(PositionStatus.Succeeded);
      expect(parent(env.current().task).node_index).toBe(liftBefore.node_index + 1);
      expectRefill(env, TransferStage.Done, baseline);
      expect(env.current().device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(env.current().device.value.liquid_path).toEqual(pumped.current.device.value.liquid_path);
      expect(env.current().device.value.resources.SYRINGE).toEqual(pumped.current.device.value.resources.SYRINGE);
      expect(visionObservationViews(env).inventories).toEqual(pumped.current.inventories);
      expect(env.writer.readTitrationRefill(env.request.request_id)).toEqual(history);
      expect(env.writer.readTitrationSegment(env.seed.first_input.request.request_id)).toEqual(firstSegment);
      const replay = expectReplay(env);
      expect(replay.status().last_verified_boundary).toEqual(env.writer.status().last_durable_boundary);
      const bytes = Buffer.from(env.files.bytes), calls = submit.mock.calls.length;
      expect((await position.execute(executionRequest(env))).status).toBe(PositionStatus.Rejected);
      expect((await new TitrationIntakeLiftExecutor({ ...env.options, store: env.writer }).execute(executionRequest(env))).status).toBe(PositionStatus.Rejected);
      expect(submit).toHaveBeenCalledTimes(calls); expect(env.files.bytes).toEqual(bytes);
    } finally { submit.mockRestore(); }
  }, 120000);

  it("真实各阶段context接受累计4步，错误refill阶段、请求phase及累计预算只在副本上拒绝", () => {
    const cases = [
      { stage: TransferStage.Lift, create: (value: ReturnType<typeof input>) => TitrationSourcePositionContext.create(value) },
      { stage: TransferStage.Valve, create: (value: ReturnType<typeof input>) => TitrationIntakeValveContext.create(value) },
      { stage: TransferStage.Pump, create: (value: ReturnType<typeof input>) => TitrationIntakePumpContext.create(value) },
      { stage: TransferStage.LiftAfter, create: (value: ReturnType<typeof input>) => TitrationIntakeLiftContext.create(value) },
    ];
    for (const entry of cases) {
      const prefix = saved(entry.stage), original = input(prefix), before = structuredClone(original);
      expect(() => entry.create(original)).not.toThrow();
      const edits = [
        (value: typeof original) => Reflect.set(parent(value.task), "refill_stage", RefillStage.Target),
        (value: typeof original) => Reflect.set(parent(value.task).refill_request!, "phase", RefillRequestPhase.Ready),
        (value: typeof original) => Reflect.set(parent(value.task), "used_steps", "5"),
        (value: typeof original) => Reflect.set(value.task.value.budgets[0]!, "used_steps", "5"),
        (value: typeof original) => { Reflect.set(parent(value.task), "used_steps", "24"); Reflect.set(value.task.value.budgets[0]!, "used_steps", "24"); },
        (value: typeof original) => { Reflect.set(parent(value.task), "reserved_steps", "1"); Reflect.set(value.task.value.budgets[0]!, "reserved_steps", "1"); },
      ];
      for (const edit of edits) { const altered = structuredClone(original); edit(altered); expect(() => entry.create(altered)).toThrow(); }
      expect(original).toEqual(before);
      expectReplay(runtime, prefix);
    }
    const pump = input(saved(TransferStage.Pump)), context = TitrationIntakePumpContext.create(pump);
    expect(BigInt(context.amount.numerator)).toBe(4997600n * BigInt(context.amount.denominator));
    expect(BigInt(context.contents_after.numerator) * 2n).toBe(9996001n * BigInt(context.contents_after.denominator));
    expect(titrationIntakePumpPolicy.createReservation(pump).unit.command).toMatchObject({ operation: NativeOperation.PumpMove, params: { delta_steps: 199904 } });
    expect(TitrationIntakeLiftContext.create(input(saved(TransferStage.LiftAfter))).preconditionFailure()).toBeNull();
    expect(TitrationIntakeLiftContext.createDone(input(saved(TransferStage.Done))).preconditionFailure()).toBeNull();
  });

  it("真实已刷盘泵预留正式恢复后保留历史、4步预算、未知内容及4997600nl占用，并拒绝旧成功settle", async () => {
    const env = runtime, prefix = reservedPump, settlement = pumpSettlement;
    if (!prefix || !settlement) throw new Error("Actual durable refill pump reservation and success settlement required.");
    const before = saved(TransferStage.Pump), progress = parent(prefix.current.task), sourceId = progress.dependency_versions.sources[0]!.inventory_id;
    const originalStock = inventories(before).find(value => value.entity_id === sourceId)!;
    expect(prefix.current.task.value).toMatchObject({ inflight_unit: { operation_id: settlement.correlation.operation_id }, progress: {
      stage: TitrationStage.Refill, refill_stage: RefillStage.Aspirate, used_steps: "4", reserved_steps: "0",
      pending_unit_id: expect.any(String), refill_request: { phase: RefillRequestPhase.Refilling },
      transfer_progress: { stage: TransferStage.Pump, pending_unit_id: expect.any(String), selected_steps: "199904", confirmed_steps: "0" } } });
    expect(inventories(prefix).find(value => value.entity_id === sourceId)?.value).toMatchObject({ remaining: originalStock.value.remaining,
      reserved: { numerator: "4997600", denominator: "1" } });
    expect(prefix.current.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown,
      candidate: { value: before.current.device.value.liquid_path.syringe_contents.value } });
    expectReplay(env, prefix);
    const source = replayVisionObservation(env, prefix.bytes, 2), files = new MemoryJournalFiles(), segment = randomUUID();
    const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, storage_epoch: 2,
      last_durable_boundary: source.status().last_verified_boundary, service_instance_id: randomUUID(), segment_id: segment,
      enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(),
      now_ms: Math.max(Date.now(), Date.parse(prefix.current.task.value.updated_at)) + 10000 })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(prefix.current.task.entity_id)!, device = writer.readDevice(prefix.current.device.entity_id)!, stock = writer.readInventory(sourceId)!;
    expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: prefix.current.task.value.budgets,
      progress: { stage: TitrationStage.Refill, refill_stage: RefillStage.Aspirate, used_steps: "4", reserved_steps: "0", dose_epoch: null,
        vision_session_id: progress.vision_session_id, refill_request: progress.refill_request } });
    expect(task.value.acceptance_resources).toEqual(prefix.current.task.value.acceptance_resources);
    expect(task.value.snapshot).toEqual(prefix.current.task.value.snapshot);
    expect(stock.value).toMatchObject({ knowledge: StateCertainty.Unknown, reserved: { numerator: "4997600", denominator: "1" },
      unresolved_effects: [settlement.correlation.operation_id] });
    expect(device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown,
      candidate: { value: before.current.device.value.liquid_path.syringe_contents.value } });
    expect(writer.readTitrationRefill(env.request.request_id)).toEqual(source.readTitrationRefill(env.request.request_id));
    expect(writer.readTitrationSegment(env.seed.first_input.request.request_id)).toEqual(source.readTitrationSegment(env.seed.first_input.request.request_id));
    expect(writer.readLatestVisionWindow(task.entity_id)).toEqual(source.readLatestVisionWindow(task.entity_id));
    const bytes = Buffer.from(files.bytes);
    expect((await writer.commit(settlement)).status).toBe(WriteStatus.Rejected);
    expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device);
    expect(writer.readInventory(stock.entity_id)).toEqual(stock); expect(files.bytes).toEqual(bytes);
    const replay = new SimulationJournalReplay(2);
    for (const line of prefix.bytes.toString("utf8").trimEnd().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), env.segment);
    for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readTask(task.entity_id)).toEqual(task); expect(replay.readDevice(device.entity_id)).toEqual(device);
    for (const id of env.inventory_ids) expect(replay.readInventory(id)).toEqual(writer.readInventory(id));
    expect(replay.readTitrationRefill(env.request.request_id)).toEqual(writer.readTitrationRefill(env.request.request_id));
  });
});
