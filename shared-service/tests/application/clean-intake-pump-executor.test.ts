import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteOutcome } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { CleanWaitDecisionKind, prepareCleanWait } from "../../src/application/tasks/clean-wait.js";
import { CleanWaitExecutor, CleanWaitStatus, CleanWaitCode } from "../../src/application/tasks/clean-wait-executor.js";
import { WriteStatus, WriteRejectionCode } from "../../../contracts/src/journal.js";
import type { SimulationValveEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { CleanValveReservation } from "../../src/application/tasks/clean-valve-transition.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { CleanIntakePumpExecutor } from "../../src/application/tasks/clean-intake-pump-executor.js";
import { CleanPositionExecutor } from "../../src/application/tasks/clean-position-executor.js";
import { CleanPositionQueryExecutor } from "../../src/application/tasks/clean-position-query-executor.js";
import { CleanValveExecutor } from "../../src/application/tasks/clean-valve-executor.js";
import { WaterIntakePumpExecutor } from "../../src/application/tasks/water-intake-pump-executor.js";
import { WaterValveExecutor } from "../../src/application/tasks/water-valve-executor.js";
import { WaterPositionExecutionStatus as PositionStatus } from "../../src/application/tasks/water-position-execution.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../../src/application/tasks/water-pump-execution.js";
import { WaterValveExecutionStatus as ValveStatus, WaterValveExecutionCode as ValveCode } from "../../src/application/tasks/water-valve-execution.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { SimulationValveEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createCleanIntakeValveContext } from "../fixtures/clean-intake-pump.js";
import { waterIntakeRuntime } from "../fixtures/water-intake-runtime.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

async function setup(at_pump = true) {
  const original = createCleanIntakeValveContext(), parent = original.task.value.progress, { content_hash: _hash, ...content } = original.task.value.snapshot;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Pre-clean required.");
  const configured = { ...content, bindings: { ...content.bindings, syringe_clean: fixtureId(44) },
    actions: { ...content.actions, pre_clean: { ...content.actions.pre_clean, intake_us: 700, dispense_us: 1700, valve_settle_ms: 650 } } };
  const seed = { ...original, task: { ...original.task, value: { ...original.task.value,
    progress: { ...parent, clean_progress: { ...parent.clean_progress, stage: CleanStage.Inspect } },
    snapshot: { ...configured, content_hash: createHash("sha256").update(canonicalJson(configured)).digest("hex") } } } };
  const env = await waterPositionRuntime(true, { prepare_valve: true, syringe_position: 0 }, seed);
  const position = new CleanPositionExecutor(env.options), query = new CleanPositionQueryExecutor(env.options);
  function cursor() {
    const task = env.current().task, progress = task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required.");
    return { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.clean_progress.node_id } };
  }
  const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
  async function toPump() {
    expect((await position.advance({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} })).status).toBe(PositionStatus.Succeeded);
    for (let index = 0; index < 3; index++) {
      const input = request(); expect((await position.execute(input)).status).toBe(PositionStatus.Succeeded);
      if (index < 2) expect((await query.execute({ ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(),
        position_operation_id: input.execution_identity.operation_id, position_commit_id: input.settle_commit_id, correlation: {} })).status).toBe(PositionStatus.Succeeded);
    }
    expect((await new CleanValveExecutor(env.options).execute(request())).status).toBe(ValveStatus.Succeeded);
  }
  try { if (at_pump) await toPump(); } catch (error) { await env.port.close(); throw error; }
  return { ...env, request, toPump };
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2), current = env.current();
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of env.input.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(env.writer.readInventory(inventory.entity_id));
  return source;
}
function phase(env: Runtime) { return JSON.parse(env.files.bytes.toString("utf8").trimEnd().split("\n").at(-1)!).payload.phase; }
function expectReserved(env: Runtime) {
  const reserve = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(record =>
    record.payload.operation === SimulationEffectOperation.IntakePump && record.payload.phase === EffectCommitPhase.Reserve);
  expect(reserve).toBeDefined(); const current = env.current();
  expect(current.task).toEqual(reserve.payload.changes[0].replacement); expect(current.device).toEqual(reserve.payload.changes[1].replacement);
  expect(env.writer.readInventory(fixtureId(44))).toEqual(reserve.payload.changes[2].replacement);
  expect(current.task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.Aspirate, deadline_at: null, pending_unit_id: expect.any(String) } });
  expect(current.device.value.liquid_path.syringe_contents.knowledge).toBe(PhysicalKnowledge.Unknown);
  expect(env.writer.readInventory(fixtureId(44))?.value.reserved).toEqual({ numerator: "5000000", denominator: "1" });
}
function gate() { let release = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }
const fault = { operation: "sync", phase: "flush", code: "injected", platform_code: null, message: "Injected clean intake failure.", write_outcome: WriteOutcome.Uncertain };
async function waitReady() {
  const env = await setup(), now_ms = env.options.now();
  try { expect((await new CleanIntakePumpExecutor({ ...env.options, now: () => now_ms }).execute(env.request())).status).toBe(Status.Succeeded); }
  catch (error) { await env.port.close(); throw error; }
  const deadline = now_ms + 500;
  const request = () => ({ ...env.request(), operation_id: randomUUID(), commit_id: randomUUID() });
  const input = (now: number) => ({ ...env.current(), now_ms: now, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!) });
  return { ...env, deadline, waitRequest: request, waitInput: input };
}
async function dispenseReady() {
  const env = await waitReady();
  try { expect((await new CleanWaitExecutor({ ...env.options, now: () => env.deadline }).execute(env.waitRequest())).status).toBe(CleanWaitStatus.Succeeded); }
  catch (error) { await env.port.close(); throw error; }
  return env;
}
describe("清洗排液阀", () => {
  it("实际取液和原期限等待后切换排液阀，保留来源依赖并完整重放", async () => {
    const env = await dispenseReady(), actor = new CleanValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = env.current(), stocks = env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)), input = env.request();
      expect((await actor.execute(input)).status).toBe(ValveStatus.Succeeded); expect(submit).toHaveBeenCalledTimes(1);
      expect(submit.mock.calls[0]?.[0].command).toMatchObject({ operation: NativeOperation.Valve, params: { pulse_width_us: 1700, settle_ms: 650 } });
      expect(before.task.value.snapshot.actions.transfer_valve?.dispense_us).toBe(1500);
      const after = env.current(), sources = before.task.value.progress!.dependency_versions.sources;
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { pending_unit_id: null, clean_progress: { stage: CleanStage.ParallelDispense, pending_unit_id: null, deadline_at: null, cycle_index: 0 } } });
      expect(after.task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(after.device, sources));
      expect(sources).toMatchObject([{ source_id: fixtureId(44), inventory_version: 3 }]);
      expect(after.device.value.liquid_path.valve).toMatchObject({ output_us: { knowledge: PhysicalKnowledge.Known, value: 1700 }, valve_version: before.device.value.liquid_path.valve.valve_version! + 2 });
      expect(after.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      expect(after.device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source); expect(after.device.value.liquid_path.invalidated_by).toEqual(before.device.value.liquid_path.invalidated_by);
      expect(after.device.value.resources).toEqual(before.device.value.resources); expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id))).toEqual(stocks);
      const record = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === input.execution_identity.operation_id);
      expect(record.payload.observation.result).toMatchObject({ operation: NativeOperation.Valve, result_code: TerminalCode.Ok, effect: Effect.Full, payload: { applied_us: 1700 } });
      expect(record.payload.observation.result.payload.settle_elapsed_ms).toBeGreaterThanOrEqual(650); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("等待阶段、旧请求、错误内容、丢失来源依赖或错误位置均拒绝", async () => {
    const env = await waitReady(), actor = new CleanValveExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const bytes = Buffer.from(env.files.bytes); expect(await actor.execute(env.request())).toMatchObject({ status: ValveStatus.Rejected, code: ValveCode.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
      expect((await new CleanWaitExecutor({ ...env.options, now: () => env.deadline }).execute(env.waitRequest())).status).toBe(CleanWaitStatus.Succeeded);
      const input = env.request(), ready = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...input, expected_task_version: 1 }, { ...input, identity: { ...input.identity, node_id: fixtureId(202) } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: ValveStatus.Rejected, code: ValveCode.InvalidState });
      for (const field of ["source", "batch", "volume", "dependencies", "position", "deadline"] as const) {
        const current = structuredClone(env.current()), progress = current.task.value.progress, path = current.device.value.liquid_path;
        if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress || path.knowledge !== PhysicalKnowledge.Known) throw new Error("Pre-clean required.");
        if (field === "source") Reflect.set(path.syringe_contents.value, "source_id", fixtureId(43));
        if (field === "batch") Reflect.set(path.syringe_contents.value, "batch_id", fixtureId(52));
        if (field === "volume") Reflect.set(path.syringe_contents.value, "volume_nl", { numerator: "5000001", denominator: "1" });
        if (field === "dependencies") Reflect.set(progress.dependency_versions, "sources", []);
        if (field === "deadline") Reflect.set(progress.clean_progress, "deadline_at", new Date(env.deadline).toISOString());
        if (field === "position") { const position = current.device.value.resources.X.position; if (position.knowledge !== PhysicalKnowledge.Known) throw new Error("Known X required."); Reflect.set(position, "value", position.value + 1); }
        expect(() => CleanValveReservation.create({ ...current, execution_identity: input.execution_identity })).toThrow();
      }
      expect(env.files.bytes).toEqual(ready); expect(submit).not.toHaveBeenCalled(); expect(actor.status().blocked).toBe(false);
      expect((await actor.execute(input)).status).toBe(ValveStatus.Succeeded);
    } finally { await env.port.close(); }
  }, 30000);
  it("排液阀预留同步前不发送，忙碌和请求副本保留身份", async () => {
    const env = await dispenseReady(), actor = new CleanValveExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const input = env.request(), original = structuredClone(input), pending = actor.execute(input);
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Dispense valve did not reach synchronization."); })]);
      expect(submit).not.toHaveBeenCalled(); expect(await actor.execute(input)).toMatchObject({ status: ValveStatus.Rejected, code: ValveCode.ExecutorBusy });
      Reflect.set(input.identity, "node_id", fixtureId(4190)); released.release(); expect((await pending).status).toBe(ValveStatus.Succeeded);
      expect(submit.mock.calls[0]?.[0].operation_id).toBe(original.execution_identity.operation_id); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("排液阀登记失败仍保存原终态，并保留清洗液与在途", async () => {
    const env = await dispenseReady();
    try {
      const before = env.current().device.value.liquid_path.syringe_contents;
      const actor = new CleanValveExecutor({ ...env.options, recorder: { recordRegistered(...args) { env.files.syncFault = fault; return env.policy.recordRegistered(...args); }, recordObservation: env.policy.recordObservation.bind(env.policy) } });
      expect(await actor.execute(env.request())).toMatchObject({ status: ValveStatus.Blocked, code: ValveCode.RegistrationNotDurable });
      expect(env.current().task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.DispenseValve, pending_unit_id: expect.any(String) } });
      expect(env.current().device.value.liquid_path.syringe_contents).toEqual(before);
      expect(env.policy.unpersistedEvidence().some(item => "event_type" in item && item.event_type === JournalEventType.DeviceObservation && item.payload.observation.kind === ObservationKind.Terminal)).toBe(true);
      expect(await actor.execute(env.request())).toMatchObject({ status: ValveStatus.Blocked, code: ValveCode.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
  it("排液阀结算同步失败保留旧预留及未知输出", async () => {
    const env = await dispenseReady(), actor = new CleanValveExecutor(env.options);
    try {
      const before = env.current().device.value.liquid_path.syringe_contents, stocks = env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id));
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: ValveStatus.Blocked, code: ValveCode.SettleNotDurable });
      expect(env.current().task.value.inflight_unit).not.toBeNull(); expect(env.current().device.value.liquid_path.valve.output_us.knowledge).toBe(PhysicalKnowledge.Unknown);
      expect(env.current().device.value.liquid_path.syringe_contents).toEqual(before); expect(env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id))).toEqual(stocks);
    } finally { await env.port.close(); }
  }, 30000);
  it("私存拒绝篡改下一阶段或内容，正式恢复拒绝原排液阀结算", async () => {
    const env = await dispenseReady(), captured: SimulationValveEffectDraft[] = [], validateValve = createValidator(SimulationValveEffectDraftSchema);
    try {
      const actor = new CleanValveExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(draft) {
          const checked = validateValve(draft);
          if (checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle) {
            captured.push(checked.value); return { status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict, message: "Hold dispense valve settlement." };
          }
          return env.writer.commit(draft);
        } } });
      expect(await actor.execute(env.request())).toMatchObject({ status: ValveStatus.Blocked, code: ValveCode.SettleNotDurable });
      const original = captured[0]; if (!original) throw new Error("Original settlement required."); const bytes = Buffer.from(env.files.bytes);
      const next = structuredClone(original), progress = next.changes[0].replacement.value.progress;
      if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required."); Reflect.set(progress.clean_progress, "stage", CleanStage.Aspirate);
      const contents = structuredClone(original), path = contents.changes[1].replacement.value.liquid_path;
      if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required."); Reflect.set(path.syringe_contents.value, "volume_nl", { numerator: "1", denominator: "1" });
      for (const draft of [next, contents]) expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected); expect(env.files.bytes).toEqual(bytes);
      const source = replay(env).sealForRecovery(), files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: env.codec,
        initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: fixtureId(4191), segment_id: fixtureId(4192), enable_simulation_commits: true, recovery_source: source });
      expect((await writer.commitRecovery({ recovery_event_id: fixtureId(4193), commit_id: fixtureId(4194), operation_id: fixtureId(4195), now_ms: env.deadline })).status).toBe(WriteStatus.Durable);
      const recovered = Buffer.from(files.bytes); expect((await writer.commit(original)).status).toBe(WriteStatus.Rejected); expect(files.bytes).toEqual(recovered);
    } finally { await env.port.close(); }
  }, 30000);
});
describe("清洗原期限等待", () => {
  it.each([0, 250])("原期限到期后延迟 %s ms 推进，提前调用及重放保留原期限", async delay => {
    const env = await waitReady(); let now_ms = env.deadline - 1;
    const actor = new CleanWaitExecutor({ ...env.options, now: () => now_ms }), submit = vi.spyOn(env.port, "submit");
    try {
      const input = env.waitRequest(), before = env.current(), stocks = env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)), bytes = Buffer.from(env.files.bytes);
      for (let index = 0; index < 2; index++) expect(await actor.execute(input)).toEqual({ status: CleanWaitStatus.Waiting, deadline_at: new Date(env.deadline).toISOString(), remaining_ms: 1 });
      expect(env.files.bytes).toEqual(bytes); expect(env.current().task).toEqual(before.task);
      const source = replay(env), restored = { ...env.waitInput(now_ms), task: source.readTask(before.task.entity_id)!, device: source.readDevice(before.device.entity_id)!,
        inventories: env.input.inventories.map(entry => source.readInventory(entry.entity_id)!) };
      expect(prepareCleanWait(restored, input.commit_id, { operation_id: input.operation_id })).toEqual({ kind: CleanWaitDecisionKind.Waiting, deadline_at: new Date(env.deadline).toISOString(), remaining_ms: 1 });
      now_ms = env.deadline + delay; const decision = prepareCleanWait(env.waitInput(now_ms), input.commit_id, { operation_id: input.operation_id });
      expect((await actor.execute(input)).status).toBe(CleanWaitStatus.Succeeded);
      const after = env.current(); expect(after.task.value.progress).toMatchObject({ node_index: before.task.value.progress!.node_index + 1,
        clean_progress: { stage: CleanStage.DispenseValve, deadline_at: null, pending_unit_id: null } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.task.value.progress?.dependency_versions).toEqual(before.task.value.progress?.dependency_versions);
      expect(after.device).toEqual(before.device); expect(env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id))).toEqual(stocks); expect(submit).not.toHaveBeenCalled();
      if (decision.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due wait required."); const committed = Buffer.from(env.files.bytes);
      expect((await env.writer.commit(decision.draft)).status).toBe(WriteStatus.AlreadyCommitted); expect(env.files.bytes).toEqual(committed); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("旧请求、父节点、空期限及库存依赖变化均拒绝且保持可用", async () => {
    const env = await waitReady(), actor = new CleanWaitExecutor({ ...env.options, now: () => env.deadline });
    try {
      const request = env.waitRequest(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...request, expected_task_version: 1 }, { ...request, identity: { ...request.identity, node_id: fixtureId(202) } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: CleanWaitStatus.Rejected, code: CleanWaitCode.InvalidState });
      const invalid = structuredClone(env.current().task), progress = invalid.value.progress;
      if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required."); Reflect.set(progress.clean_progress, "deadline_at", null);
      const badTask = new CleanWaitExecutor({ ...env.options, store: { readTask: () => invalid, readDevice: env.writer.readDevice.bind(env.writer),
        readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      expect(await badTask.execute(request)).toMatchObject({ status: CleanWaitStatus.Rejected, code: CleanWaitCode.InvalidState });
      const badStock = new CleanWaitExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer),
        readInventory(id) { const stock = env.writer.readInventory(id); return stock ? { ...stock, version: stock.version + 1 } : null; }, commit: env.writer.commit.bind(env.writer) } });
      expect(await badStock.execute(request)).toMatchObject({ status: CleanWaitStatus.Rejected, code: CleanWaitCode.InvalidState });
      expect(env.files.bytes).toEqual(bytes); expect(actor.status().blocked).toBe(false); expect((await actor.execute(request)).status).toBe(CleanWaitStatus.Succeeded);
    } finally { await env.port.close(); }
  }, 30000);
  it("等待核对清洗来源、批次和精确液量，等价分数可以推进", async () => {
    const env = await waitReady();
    try {
      const request = env.waitRequest();
      for (const changed of [{ source_id: fixtureId(43) }, { batch_id: fixtureId(52) }, { volume_nl: { numerator: "5000001", denominator: "1" } }]) {
        const input = structuredClone(env.waitInput(env.deadline)), path = input.device.value.liquid_path;
        if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
        for (const [key, value] of Object.entries(changed)) Reflect.set(path.syringe_contents.value, key, value);
        expect(() => prepareCleanWait(input, request.commit_id, { operation_id: request.operation_id })).toThrow();
      }
      const equivalent = structuredClone(env.waitInput(env.deadline)), path = equivalent.device.value.liquid_path;
      if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
      Reflect.set(path.syringe_contents.value, "volume_nl", { numerator: "10000000", denominator: "2" });
      expect(prepareCleanWait(equivalent, request.commit_id, { operation_id: request.operation_id }).kind).toBe(CleanWaitDecisionKind.Advance);
      expect(env.current().task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.Settle } });
    } finally { await env.port.close(); }
  }, 30000);
  it("提前推进或篡改期限及库存版本时私存拒绝，合法哈希仍拒绝重放", async () => {
    const env = await waitReady();
    try {
      const request = env.waitRequest(), decision = prepareCleanWait(env.waitInput(env.deadline), request.commit_id, { operation_id: request.operation_id });
      if (decision.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due wait required.");
      const early = structuredClone(decision.draft); Reflect.set(early.payload, "now_ms", env.deadline - 1);
      Reflect.set(early.changes[0].replacement.value, "updated_at", new Date(env.deadline - 1).toISOString());
      const period = structuredClone(decision.draft), progress = period.changes[0].replacement.value.progress;
      if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required."); Reflect.set(progress.clean_progress, "deadline_at", new Date(env.deadline).toISOString());
      const stock = structuredClone(decision.draft); Reflect.set(stock.payload, "expected_inventory_version", stock.payload.expected_inventory_version + 1);
      const bytes = Buffer.from(env.files.bytes), before = env.current();
      for (const draft of [early, period, stock]) expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes); expect(env.current().task).toEqual(before.task);
      const source = replay(env), boundary = source.status().last_verified_boundary; if (!boundary) throw new Error("Boundary required.");
      const { event_type, correlation, payload, ...fields } = early;
      const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash,
        event_id: fixtureId(4090), service_instance_id: env.options.service_instance_id, segment_id: env.segment, recorded_at: new Date(env.deadline).toISOString() });
      expect(() => source.consumeLine(encoded.bytes, env.segment)).toThrow("Clean wait does not match"); expect(source.status().last_verified_boundary).toEqual(boundary);
    } finally { await env.port.close(); }
  }, 30000);
  it("同步前保持原任务，忙碌门禁及请求副本保留身份", async () => {
    const env = await waitReady(), actor = new CleanWaitExecutor({ ...env.options, now: () => env.deadline }), entered = gate(), released = gate();
    try {
      const before = env.current(), request = env.waitRequest(); env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const pending = actor.execute(request); await Promise.race([entered.promise, pending.then(() => { throw new Error("Wait did not reach synchronization."); })]);
      expect(env.current().task).toEqual(before.task); expect(await actor.execute(request)).toMatchObject({ status: CleanWaitStatus.Rejected, code: CleanWaitCode.ExecutorBusy });
      Reflect.set(request.identity, "node_id", fixtureId(4091)); released.release(); expect((await pending).status).toBe(CleanWaitStatus.Succeeded); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("同步失败保留原期限和实体，后续等待保持阻塞", async () => {
    const env = await waitReady(), actor = new CleanWaitExecutor({ ...env.options, now: () => env.deadline });
    try {
      const before = env.current(); env.files.syncFault = fault;
      expect(await actor.execute(env.waitRequest())).toMatchObject({ status: CleanWaitStatus.Blocked, code: CleanWaitCode.CommitNotDurable });
      expect(env.current().task).toEqual(before.task); expect(env.current().device).toEqual(before.device);
      expect(await actor.execute(env.waitRequest())).toMatchObject({ status: CleanWaitStatus.Blocked, code: CleanWaitCode.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
  it("等待提交后存储代次变化时返回阻塞，已提交进度可重放", async () => {
    const env = await waitReady(); let epoch = 1;
    try {
      const actor = new CleanWaitExecutor({ ...env.options, now: () => env.deadline, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: epoch }) });
      env.files.beforeSync = async () => { epoch = 2; };
      expect(await actor.execute(env.waitRequest())).toMatchObject({ status: CleanWaitStatus.Blocked, code: CleanWaitCode.StorageEpochChanged });
      expect(env.current().task.value.progress).toMatchObject({ clean_progress: { stage: CleanStage.DispenseValve, deadline_at: null } }); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("正式恢复中断等待，拒绝旧到期候选", async () => {
    const env = await waitReady();
    try {
      const request = env.waitRequest(), decision = prepareCleanWait(env.waitInput(env.deadline), request.commit_id, { operation_id: request.operation_id });
      if (decision.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due wait required.");
      const source = replay(env).sealForRecovery(), files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: env.codec,
        initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2, service_instance_id: fixtureId(4092), segment_id: fixtureId(4093),
        enable_simulation_commits: true, recovery_source: source });
      expect((await writer.commitRecovery({ recovery_event_id: fixtureId(4094), commit_id: fixtureId(4095), operation_id: fixtureId(4096), now_ms: env.deadline })).status).toBe(WriteStatus.Durable);
      const bytes = Buffer.from(files.bytes); expect((await writer.commit(decision.draft)).status).toBe(WriteStatus.Rejected); expect(files.bytes).toEqual(bytes);
    } finally { await env.port.close(); }
  }, 30000);
});
describe("清洗针筒取液发送执行器", () => {
  it("独立模拟 Pico 串联清洗定位、切阀与取液，保存独立来源及原期限并重放", async () => {
    const env = await setup(), now_ms = env.options.now(), actor = new CleanIntakePumpExecutor({ ...env.options, now: () => now_ms });
    const before = env.current(), submit = vi.spyOn(env.port, "submit"), reads = vi.spyOn(env.writer, "readInventory"), input = env.request();
    try {
      expect((await actor.execute({ ...input, correlation: { communication_generation: fixtureId(3999), pico_request_id: 999 } })).status).toBe(Status.Succeeded);
      expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0]?.[0]).toMatchObject({ resources: [DeviceResource.Syringe],
        command: { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: 200000 } },
        reservation_commit_ids: [input.reserve_commit_id], correlation: { communication_generation: before.device.value.communication_generation } });
      expect(submit.mock.calls[0]?.[0].correlation.pico_request_id).toBeUndefined(); expect(reads.mock.calls.every(([id]) => id === fixtureId(44))).toBe(true);
      const after = env.current(), stock = env.writer.readInventory(fixtureId(44))!;
      expect(after.task.value).toMatchObject({ inflight_unit: null, progress: { pending_unit_id: null, total_steps: "100", delivered_steps: "0",
        clean_progress: { stage: CleanStage.Settle, pending_unit_id: null, deadline_at: new Date(now_ms + 500).toISOString() } } });
      expect(after.task.value.progress?.dependency_versions).toMatchObject({ device_state_version: after.device.value.device_state_version,
        liquid_path_version: after.device.value.liquid_path.version, sources: [{ source_id: fixtureId(44), inventory_id: stock.entity_id, inventory_version: stock.version }] });
      expect(after.device.value.liquid_path).toMatchObject({ knowledge: PhysicalKnowledge.Known, skip_basis: null,
        syringe_contents: { value: { volume_nl: { numerator: "5000000", denominator: "1" }, source_id: fixtureId(44), batch_id: null } } });
      expect(stock.value).toMatchObject({ remaining: { numerator: "95000000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(after.task.value.budgets).toEqual(before.task.value.budgets); expect(after.device.value.liquid_path.last_completed_action).toEqual(before.device.value.liquid_path.last_completed_action);
      for (const inventory of env.input.inventories) if (inventory.entity_id !== stock.entity_id) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
      const observed = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)).find(record =>
        record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === input.execution_identity.operation_id);
      expect(observed.payload.observation.result).toMatchObject({ operation: NativeOperation.PumpMove, result_code: TerminalCode.Ok,
        effect: Effect.Full, payload: { requested_steps: 200000, sent_steps: 200000, board_delta: 200000 } }); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("错误阶段、旧版本、父节点或缺失清洗库存时拒绝，实例保持可用", async () => {
    const env = await setup(false), actor = new CleanIntakePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
    try {
      const before = Buffer.from(env.files.bytes); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(before); await env.toPump(); submit.mockClear();
      const input = env.request(), bytes = Buffer.from(env.files.bytes);
      for (const invalid of [{ ...input, expected_task_version: 1 }, { ...input, identity: { ...input.identity, node_id: fixtureId(202) } }])
        expect(await actor.execute(invalid)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      const missing = new CleanIntakePumpExecutor({ ...env.options, store: { readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer),
        readInventory: () => null, commit: env.writer.commit.bind(env.writer) } });
      expect(await missing.execute(input)).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes); expect(actor.status().blocked).toBe(false);
      expect((await actor.execute(input)).status).toBe(Status.Succeeded); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("非首循环的上下文错误映射普通拒绝，实例保持可用", async () => {
    const env = await setup(), invalid = structuredClone(env.current().task), progress = invalid.value.progress, submit = vi.spyOn(env.port, "submit"); let changed = true;
    try {
      if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required."); Reflect.set(progress.clean_progress, "cycle_index", 1);
      const actor = new CleanIntakePumpExecutor({ ...env.options, store: { readTask: id => changed ? invalid : env.writer.readTask(id),
        readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer), commit: env.writer.commit.bind(env.writer) } });
      const bytes = Buffer.from(env.files.bytes); expect(await actor.execute(env.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
      expect(actor.status().blocked).toBe(false); expect(submit).not.toHaveBeenCalled(); expect(env.files.bytes).toEqual(bytes);
      changed = false; expect((await actor.execute(env.request())).status).toBe(Status.Succeeded);
    } finally { await env.port.close(); }
  }, 30000);
  it("清洗与加水有效取液任务互换执行器时双向拒绝", async () => {
    const clean = await setup();
    try {
      const water = await waterIntakeRuntime(0, true);
      try {
        const request = () => ({ task_id: water.input.task.entity_id, expected_task_version: water.current().task.value.task_version,
          identity: { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(210) }, execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
          reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
        expect((await water.position.advance({ ...request(), operation_id: randomUUID(), commit_id: randomUUID() })).status).toBe(PositionStatus.Succeeded);
        expect((await new WaterValveExecutor(water.options).execute(request())).status).toBe(ValveStatus.Succeeded);
        const cleanBytes = Buffer.from(clean.files.bytes), waterBytes = Buffer.from(water.files.bytes), cleanSubmit = vi.spyOn(clean.port, "submit"), waterSubmit = vi.spyOn(water.port, "submit");
        expect(await new CleanIntakePumpExecutor(water.options).execute(request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
        expect(await new WaterIntakePumpExecutor(clean.options).execute(clean.request())).toMatchObject({ status: Status.Rejected, code: Code.InvalidState });
        expect(cleanSubmit).not.toHaveBeenCalled(); expect(waterSubmit).not.toHaveBeenCalled(); expect(clean.files.bytes).toEqual(cleanBytes); expect(water.files.bytes).toEqual(waterBytes);
        expect((await new WaterIntakePumpExecutor(water.options).execute(request())).status).toBe(Status.Succeeded);
        expect((await new CleanIntakePumpExecutor(clean.options).execute(clean.request())).status).toBe(Status.Succeeded); replay(clean);
      } finally { await water.port.close(); }
    } finally { await clean.port.close(); }
  }, 30000);
  it("预留同步前不发送，忙碌门禁及请求副本保持清洗身份", async () => {
    const env = await setup(), actor = new CleanIntakePumpExecutor(env.options), entered = gate(), released = gate(), submit = vi.spyOn(env.port, "submit");
    try {
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) { entered.release(); await released.promise; } };
      const input = env.request(), original = structuredClone(input), pending = actor.execute(input);
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Reservation did not reach synchronization."); })]);
      expect(submit).not.toHaveBeenCalled(); expect(await actor.execute(input)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      Reflect.set(input.identity, "node_id", fixtureId(3999)); Reflect.set(input.execution_identity, "operation_id", fixtureId(3998)); released.release();
      expect((await pending).status).toBe(Status.Succeeded); expect(submit.mock.calls[0]?.[0].operation_id).toBe(original.execution_identity.operation_id); replay(env);
    } finally { released.release(); await env.port.close(); }
  }, 30000);
  it("登记保存失败仍保留原终态、在途及清洗库存占用", async () => {
    const env = await setup();
    try {
      const actor = new CleanIntakePumpExecutor({ ...env.options, recorder: {
        recordRegistered(...args) { env.files.syncFault = fault; return env.policy.recordRegistered(...args); }, recordObservation: env.policy.recordObservation.bind(env.policy) } });
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.RegistrationNotDurable }); expectReserved(env);
      expect(env.policy.unpersistedEvidence().some(item => "event_type" in item && item.event_type === JournalEventType.DeviceObservation && item.payload.observation.kind === ObservationKind.Terminal)).toBe(true);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked });
    } finally { await env.port.close(); }
  }, 30000);
  it("预留发布后存储代次变化时不发送，保留清洗三实体预留", async () => {
    const env = await setup(), submit = vi.spyOn(env.port, "submit"); let epoch = 1;
    try {
      const actor = new CleanIntakePumpExecutor({ ...env.options, authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: epoch }) });
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Reserve) epoch = 2; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.StorageEpochChanged }); expectReserved(env); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { await env.port.close(); }
  }, 30000);
  it("结算同步失败保留清洗取液预留并阻塞后续发送", async () => {
    const env = await setup();
    try {
      const actor = new CleanIntakePumpExecutor(env.options), submit = vi.spyOn(env.port, "submit");
      env.files.beforeSync = async () => { if (phase(env) === EffectCommitPhase.Settle) env.files.syncFault = fault; };
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable }); expectReserved(env);
      expect(await actor.execute(env.request())).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expect(submit).toHaveBeenCalledTimes(1);
    } finally { await env.port.close(); }
  }, 30000);
});
