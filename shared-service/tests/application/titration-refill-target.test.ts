import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationBusinessDraftSchema, SimulationBusinessRecordSchema, SimulationPositionEffectDraftSchema, SimulationValveEffectDraftSchema } from "../../../contracts/src/simulation-commit.js";
import type { SimulationPositionEffectDraft, SimulationValveEffectDraft } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { TitrationLifecycleOperation, TitrationTargetDraftSchema } from "../../../contracts/src/titration-lifecycle-commit.js";
import type { TitrationTargetDraft } from "../../../contracts/src/titration-lifecycle-commit.js";
import { RefillRequestPhase, RefillStage } from "../../../contracts/src/titration-progress.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { TitrationDispenseValveContext } from "../../src/application/actions/titration-dispense-valve-context.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { TitrationTargetPositionContext } from "../../src/application/actions/titration-target-position.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { TitrationDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { TitrationIntakePumpContext } from "../../src/application/tasks/titration/titration-intake-pump-context.js";
import { TitrationIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { TitrationSourcePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { prepareTitrationTargetCommit } from "../../src/application/tasks/titration/titration-target-commit.js";
import { TitrationTargetContext } from "../../src/application/tasks/titration/titration-target-context.js";
import { TitrationTargetPositionExecutor, TitrationTargetPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus as PositionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterValveExecutionStatus as ValveStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { captureRefillTarget as capture, refillTargetCursor as cursor, refillTargetExecutionRequest as executionRequest,
  refillTargetInput as input, refillTargetInventories as inventories, refillTargetParent as parent,
  refillTargetPreparationIdentity as preparationIdentity, titrationRefillTargetRuntime } from "../fixtures/titration-refill-target.js";
import type { RefillTargetPrefix as Prefix } from "../fixtures/titration-refill-target.js";
import { segmentExecutionRequest, segmentWriteInput } from "../fixtures/titration-segment-runtime.js";
import { TitrationSegmentExecutor } from "../../src/application/tasks/titration/titration-segment-executor.js";
import { TitrationSegmentExecutionStatus } from "../../src/application/tasks/titration/titration-segment-execution.js";
import { VisionContextOperation } from "../../../contracts/src/vision-window-commit.js";
import type { VisionWindowIdentity } from "../../../contracts/src/vision-window-commit.js";
import { replayVisionObservation, visionObservationGate, visionObservationViews } from "../fixtures/vision-ready-observation.js";

type Runtime = Awaited<ReturnType<typeof titrationRefillTargetRuntime>>;
type Candidate = TitrationTargetDraft | SimulationPositionEffectDraft | SimulationValveEffectDraft;
const validBusinessCommit = createValidator(SimulationBusinessDraftSchema), validBusinessRecord = createValidator(SimulationBusinessRecordSchema);
const validPosition = createValidator(SimulationPositionEffectDraftSchema), validValve = createValidator(SimulationValveEffectDraftSchema);
const validTarget = createValidator(TitrationTargetDraftSchema);
let runtime: Runtime;
const targets = new Map<TransferStage, Prefix>();
let reservedValve: Prefix | undefined;
let valveSettlement: SimulationValveEffectDraft | undefined;
let prepareCandidate: TitrationTargetDraft | undefined;
let tamperChecks = 0;
const tamperedPrefixes: Readonly<{ forged: Candidate; prefix: Prefix }>[] = [];
function saved(stage: TransferStage): Prefix {
  const prefix = targets.get(stage);
  if (!prefix) throw new Error(`Real refill target ${stage} prefix required.`);
  return prefix;
}
function source(stage: TransferStage): Prefix {
  const prefix = runtime.source_prefixes.get(stage);
  if (!prefix) throw new Error(`Real refill source ${stage} prefix required.`);
  return prefix;
}
function expectReplay(env: Runtime, prefix = capture(env)) {
  const replay = replayVisionObservation(env, prefix.bytes, 1), current = prefix.current;
  expect(replay.readTask(current.task.entity_id)).toEqual(current.task);
  expect(replay.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of inventories(prefix)) expect(replay.readInventory(inventory.entity_id)).toEqual(inventory);
  expect(replay.readTitrationRefill(env.request.request_id)).toEqual(env.writer.readTitrationRefill(env.request.request_id));
  expect(replay.readTitrationSegment(env.seed.first_input.request.request_id)).toEqual(env.writer.readTitrationSegment(env.seed.first_input.request.request_id));
  expect(replay.readTitrationSegment(env.request.request_id)).toBeNull();
  expect(replay.readLatestVisionWindow(current.task.entity_id)).toEqual(env.window);
  return replay;
}
function candidateProgress(candidate: Candidate) {
  const task = candidate.changes[0].replacement;
  if ("phase" in candidate.payload && candidate.payload.phase === EffectCommitPhase.Reserve) {
    const next = task.value.inflight_unit?.next_progress;
    if (next?.action !== ActionType.Titrate || next.completed || !next.transfer_progress) throw new Error("Actual refill next progress required.");
    return next;
  }
  return parent(task);
}
async function verifyRefillWindow(env: Runtime, operation_id: string) {
  const before = env.current(), history = env.writer.readTitrationRefill(env.request.request_id);
  const identity: VisionWindowIdentity = { commit_id: randomUUID(), operation_id: randomUUID(), dose_epoch: randomUUID(), now_ms: env.options.now() };
  const open = (valve = operation_id, value = identity) => env.writer.openRefillVisionWindow(env.session, env.binding_id, env.request.request_id, valve, value);
  expect((await open(randomUUID())).status).toBe(WriteStatus.Rejected);
  expect((await open(operation_id, { ...identity, dose_epoch: env.request.dose_epoch })).status).toBe(WriteStatus.Rejected);
  const opened = await open();
  expect(opened.status).toBe(WriteStatus.Durable);
  const window = env.writer.readLatestVisionWindow(before.task.entity_id)!;
  expect(window.commit.payload).toMatchObject({ operation: VisionContextOperation.RefillWindow, refill_request_id: env.request.request_id,
    valve_operation_id: operation_id, dose_epoch: identity.dose_epoch, refill_event_id: history?.receipt.event_id });
  expect(parent(env.current().task)).toMatchObject({ stage: TitrationStage.Vision, dose_epoch: identity.dose_epoch,
    refill_stage: null, refill_request: null, used_steps: "4", reserved_steps: "0" });
  expect(env.current().device).toEqual(before.device);
  expect((await open()).status).toBe(WriteStatus.AlreadyCommitted);
  expect((await open(operation_id, { ...identity, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
  const fresh = segmentExecutionRequest(window);
  const old = { ...fresh, request: { ...fresh.request, dose_epoch: env.request.dose_epoch } };
  expect((await env.writer.reserveTitrationSegment(env.session, env.binding_id, segmentWriteInput(old, identity.now_ms))).status).toBe(WriteStatus.Rejected);
  await env.command({ operation: NativeOperation.Ping, params: {} });
  const result = await new TitrationSegmentExecutor(env.options).execute(env.session, env.binding_id, fresh);
  expect(result, JSON.stringify(result)).toMatchObject({ status: TitrationSegmentExecutionStatus.Succeeded });
  expect(parent(env.current().task)).toMatchObject({ used_steps: "8", reserved_steps: "0", dose_epoch: null });
  expect(env.writer.readTitrationRefill(env.request.request_id)).toEqual(history);
  env.vision.disconnect();
  expect((await open(operation_id, { ...identity, commit_id: randomUUID() })).status).toBe(WriteStatus.Rejected);
  const replay = replayVisionObservation(env);
  expect(replay.readLatestVisionWindow(before.task.entity_id)).toEqual(window);
  expect(replay.readTask(before.task.entity_id)).toEqual(env.current().task);
  expect(replay.readDevice(before.device.entity_id)).toEqual(env.current().device);
  expect(replay.readTitrationSegment(fresh.request.request_id)).toEqual(env.writer.readTitrationSegment(fresh.request.request_id));
  expect(replay.readTitrationRefill(env.request.request_id)).toEqual(history);
}
async function rejectTampered(env: Runtime, candidate: Candidate) {
  for (const field of ["budget", "request"] as const) {
    const forged = structuredClone(candidate), progress = candidateProgress(forged);
    if (field === "budget") {
      Reflect.set(progress, "used_steps", "5");
      Reflect.set(forged.changes[0].replacement.value.budgets[0]!, "used_steps", "5");
    } else {
      if (!progress.refill_request) throw new Error("Actual refill request required.");
      Reflect.set(progress.refill_request, "phase", progress.refill_request.phase === RefillRequestPhase.Ready
        ? RefillRequestPhase.Refilling : RefillRequestPhase.Ready);
    }
    expect(validBusinessCommit(forged).valid).toBe(true);
    const prefix = capture(env);
    expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
    expect(visionObservationViews(env)).toEqual(prefix.current);
    expect(env.files.bytes.equals(prefix.bytes)).toBe(true);
    tamperedPrefixes.push({ forged, prefix }); tamperChecks += 1;
  }
}
function rejectTamperedReplay(env: Runtime, forged: Candidate, prefix: Prefix): void {
  const replay = expectReplay(env, prefix), boundary = replay.status().last_verified_boundary!;
  const { event_type, correlation, payload, ...fields } = forged;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
    record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash, event_id: randomUUID(),
    service_instance_id: env.service_instance_id, segment_id: env.segment, recorded_at: new Date().toISOString(),
  });
  expect(validBusinessRecord(JSON.parse(Buffer.from(encoded.bytes).toString("utf8"))).valid).toBe(true);
  expect(() => replay.consumeLine(encoded.bytes, env.segment)).toThrow();
  expect(replay.status().last_verified_boundary).toEqual(boundary);
  expect(replay.readTask(prefix.current.task.entity_id)).toEqual(prefix.current.task);
  expect(replay.readDevice(prefix.current.device.entity_id)).toEqual(prefix.current.device);
  for (const inventory of inventories(prefix)) expect(replay.readInventory(inventory.entity_id)).toEqual(inventory);
  expect(replay.readTitrationRefill(env.request.request_id)).toEqual(env.writer.readTitrationRefill(env.request.request_id));
  expect(replay.readTitrationSegment(env.seed.first_input.request.request_id)).toEqual(env.writer.readTitrationSegment(env.seed.first_input.request.request_id));
  expect(replay.readLatestVisionWindow(prefix.current.task.entity_id)).toEqual(env.window);
}
const targetStages: Readonly<Partial<Record<TransferStage, RefillStage>>> = {
  [TransferStage.Lift]: RefillStage.Target, [TransferStage.Move]: RefillStage.Target,
  [TransferStage.Lower]: RefillStage.LowerTarget, [TransferStage.Valve]: RefillStage.DispenseValve, [TransferStage.Done]: RefillStage.Done,
};
function expectTarget(env: Runtime, stage: TransferStage, baseline: Prefix) {
  const current = visionObservationViews(env), initial = parent(baseline.current.task), progress = parent(current.task);
  expect(progress).toMatchObject({ stage: TitrationStage.Refill, refill_stage: targetStages[stage], completed: false,
    budget_nl: "575", used_steps: "4", reserved_steps: "0", vision_session_id: initial.vision_session_id,
    dose_epoch: null, active_segment: null, final_review: null, endpoint: null, clean_progress: null, pending_unit_id: null,
    refill_request: { request_id: env.request.request_id, logical_operation_id: env.request.logical_operation_id,
      dose_epoch: env.request.dose_epoch, phase: stage === TransferStage.Done ? RefillRequestPhase.Ready : RefillRequestPhase.Refilling },
    transfer_progress: { stage, direction: TransferDirection.Dispense, location: { kind: TransferLocationKind.Target, tube_id: 0 },
      selected_steps: "0", confirmed_steps: "0", pending_unit_id: null } });
  expect(current.task.value.inflight_unit).toBeNull();
  expect(current.task.value.budgets).toEqual(baseline.current.task.value.budgets);
  expect(current.task.value.acceptance_resources).toEqual(baseline.current.task.value.acceptance_resources);
  expect(current.task.value.snapshot).toEqual(baseline.current.task.value.snapshot);
  expect(current.inventories).toEqual(baseline.current.inventories);
  expect(current.device.value.liquid_path.syringe_contents).toEqual(baseline.current.device.value.liquid_path.syringe_contents);
  expect(current.device.value.resources.SYRINGE).toEqual(baseline.current.device.value.resources.SYRINGE);
  expect(progress.dependency_versions).toEqual(intakeDependencyVersions(current.device, initial.dependency_versions.sources));
  targets.set(stage, capture(env));
}

describe("滴定补取返回目标与机械就绪", () => {
  beforeAll(async () => { runtime = await titrationRefillTargetRuntime(); }, 120000);
  afterAll(async () => { if (runtime) { runtime.files.beforeSync = null; runtime.session.release(runtime.binding_id); await runtime.port.close(); } });

  it("一个Worker从真实100nl及补取来源Done返回目标，准备sync前零发送，最终Refill/Done/Ready并整链重放", async () => {
    const env = runtime, baseline = source(TransferStage.Done), initial = parent(baseline.current.task);
    const history = env.writer.readTitrationRefill(env.request.request_id), firstSegment = env.writer.readTitrationSegment(env.seed.first_input.request.request_id);
    expect(history).toMatchObject({ segment_accepted: false }); expect(firstSegment).not.toBeNull();
    expect(initial).toMatchObject({ stage: TitrationStage.Refill, refill_stage: RefillStage.LiftAfter, used_steps: "4", reserved_steps: "0",
      transfer_progress: { stage: TransferStage.Done, selected_steps: "199904", confirmed_steps: "199904" } });
    expect(baseline.current.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known,
      value: { volume_nl: { numerator: "9996001", denominator: "2" } } });
    for (const prefix of env.source_prefixes.values()) {
      expect(parent(prefix.current.task)).toMatchObject({ stage: TitrationStage.Refill, used_steps: "4", reserved_steps: "0", dose_epoch: null,
        vision_session_id: initial.vision_session_id, refill_request: { phase: RefillRequestPhase.Refilling } });
      expect(prefix.current.task.value.acceptance_resources).toEqual(env.before_source.current.task.value.acceptance_resources);
      expect(prefix.current.task.value.snapshot).toEqual(env.before_source.current.task.value.snapshot);
    }
    const preparedInput = input(baseline), identity = preparationIdentity(baseline), candidate = prepareTitrationTargetCommit(preparedInput, identity);
    prepareCandidate = candidate;
    expect(validTarget(candidate).valid).toBe(true);
    expect(candidate.payload).toEqual({ operation: TitrationLifecycleOperation.PrepareTarget, action_result: null,
      device_id: baseline.current.device.entity_id, expected_device_version: baseline.current.device.version,
      parent_node_id: initial.node_id, transfer_node_id: identity.transfer_node_id, now_ms: preparedInput.now_ms });
    expect(candidate.correlation).toEqual({ task_id: baseline.current.task.entity_id, action_id: initial.action_id, operation_id: identity.operation_id });
    expect(candidate.input_event_ids).toEqual([]); expect(candidate.settlement_keys).toEqual([]);
    expect(identity.transfer_node_id).not.toBe(initial.node_id); expect(identity.transfer_node_id).not.toBe(initial.transfer_progress!.node_id);
    await rejectTampered(env, candidate);
    const submit = vi.spyOn(env.port, "submit"), entered = visionObservationGate(), released = visionObservationGate();
    const sendCount = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line))
      .filter(record => record.event_type === JournalEventType.SendIntent).length;
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.commit(candidate);
    try {
      await Promise.race([entered.promise, pending.then(result => { throw new Error(`Target preparation missed sync: ${JSON.stringify(result)}`); })]);
      expect(visionObservationViews(env)).toEqual(baseline.current); expect(submit).not.toHaveBeenCalled();
      expect(env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line))
        .filter(record => record.event_type === JournalEventType.SendIntent)).toHaveLength(sendCount);
      released.release(); expect((await pending).status).toBe(WriteStatus.Durable);
    } finally { released.release(); await pending; env.files.beforeSync = null; }
    expect(submit).not.toHaveBeenCalled(); expect(env.current().device).toEqual(baseline.current.device);
    expectTarget(env, TransferStage.Lift, baseline);
    expect(env.current().task).toEqual(candidate.changes[0].replacement);
    expect(env.current().task.version).toBe(baseline.current.task.version + 1);
    expect(env.current().task.value.task_version).toBe(baseline.current.task.value.task_version + 1);
    expect(env.current().task.value.progress_seq).toBe(baseline.current.task.value.progress_seq + 1);
    expect(parent(env.current().task).node_index).toBe(initial.node_index + 1);
    const failures: unknown[] = []; let inspectedPosition = false;
    const position = new TitrationTargetPositionExecutor({ ...env.options, store: {
      readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
      async commit(draft) {
        const checked = validPosition(draft);
        if (checked.valid && !inspectedPosition) {
          inspectedPosition = true;
          try { await rejectTampered(env, checked.value); } catch (error) { failures.push(error); throw error; }
        }
        return env.writer.commit(draft);
      },
    } }), query = new TitrationTargetPositionQueryExecutor({ ...env.options, store: env.writer });
    let anchor = { position_operation_id: identity.operation_id, position_commit_id: identity.commit_id }, queryCount = 0;
    const transport: { at: string; code: string | null; operation_id: string | null }[] = [];
    const unsubscribe = env.port.observe(({ observation, observed_at, operation_id }) => {
      if (observation.kind !== ObservationKind.Transport) return;
      transport.push({ at: observed_at, code: observation.code, operation_id });
      if (transport.length > 12) transport.shift();
    });
    try {
      for (const stage of [TransferStage.Lift, TransferStage.Move, TransferStage.Lower] as const) {
        await env.command({ operation: NativeOperation.Ping, params: {} });
        const current = env.current(), missing = stage === TransferStage.Move ? current.device.value.platform_version === null
          : current.device.value.resources.Z.resource_version === null;
        if (missing) {
          const request = { ...cursor(env), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} };
          expect((await query.execute(request)).status).toBe(PositionStatus.Succeeded);
          const records = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
          expect(records.find(record => record.event_type === JournalEventType.SendIntent && record.correlation.operation_id === request.operation_id))
            .toMatchObject({ payload: { reservation_commit_ids: [anchor.position_commit_id] } });
          expect(records.find(record => record.event_type === JournalEventType.TaskPositionRefreshed && record.payload.commit_id === request.commit_id))
            .toMatchObject({ payload: { ...anchor } });
          queryCount += 1;
        }
        targets.set(stage, capture(env));
        const before = capture(env), request = executionRequest(env), bytes = Buffer.from(env.files.bytes), calls = submit.mock.calls.length;
        expect((await new TitrationSourcePositionExecutor({ ...env.options, store: env.writer }).execute(request)).status).toBe(PositionStatus.Rejected);
        expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).toHaveBeenCalledTimes(calls);
        const decision = TitrationTargetPositionContext.create(env.current()).decide();
        if (decision.kind === TransferPositionDecisionKind.Advance) {
          const advance = { ...cursor(env), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} };
          expect((await position.advance(advance)).status).toBe(PositionStatus.Succeeded);
          anchor = { position_operation_id: advance.operation_id, position_commit_id: advance.commit_id };
        } else {
          const result = await position.execute(request); if (failures.length) throw failures[0];
          if (result.status !== PositionStatus.Succeeded) {
            const ticket = submit.mock.results.at(-1)?.value;
            throw new Error(JSON.stringify({ stage, result, registered: await ticket?.registered, transport, policy: env.policy.status() }));
          }
          anchor = { position_operation_id: request.execution_identity.operation_id, position_commit_id: request.settle_commit_id };
        }
        expect(parent(env.current().task).node_index).toBe(parent(before.current.task).node_index + 1);
        const next = { [TransferStage.Lift]: TransferStage.Move, [TransferStage.Move]: TransferStage.Lower, [TransferStage.Lower]: TransferStage.Valve }[stage];
        expectTarget(env, next, baseline); expect(env.current().device.value.liquid_path).toEqual(baseline.current.device.value.liquid_path);
      }
      expect(queryCount).toBeGreaterThan(0); expect(inspectedPosition).toBe(true);
      await env.command({ operation: NativeOperation.Ping, params: {} }); targets.set(TransferStage.Valve, capture(env));
      const valveBefore = capture(env), valveRequest = executionRequest(env), calls = submit.mock.calls.length, bytes = Buffer.from(env.files.bytes);
      expect((await new TitrationIntakeValveExecutor({ ...env.options, store: env.writer }).execute(valveRequest)).status).toBe(ValveStatus.Rejected);
      expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).toHaveBeenCalledTimes(calls);
      const valve = new TitrationDispenseValveExecutor({ ...env.options, store: {
        readTask: env.writer.readTask.bind(env.writer), readDevice: env.writer.readDevice.bind(env.writer), readInventory: env.writer.readInventory.bind(env.writer),
        async commit(draft) {
          const checked = validValve(draft);
          if (!checked.valid) throw new Error("Actual refill dispense valve draft required.");
          if (checked.value.payload.phase === EffectCommitPhase.Settle) {
            valveSettlement = checked.value;
            try { await rejectTampered(env, checked.value); } catch (error) { failures.push(error); throw error; }
          }
          const result = await env.writer.commit(draft);
          if (checked.value.payload.phase === EffectCommitPhase.Reserve && result.status === WriteStatus.Durable) reservedValve = capture(env);
          return result;
        },
      } });
      const result = await valve.execute(valveRequest); if (failures.length) throw failures[0];
      expect(result.status).toBe(ValveStatus.Succeeded); expect(tamperChecks).toBe(6);
      expectTarget(env, TransferStage.Done, baseline);
      expect(parent(env.current().task).node_index).toBe(parent(valveBefore.current.task).node_index + 1);
      const configuration = baseline.current.task.value.snapshot.actions.transfer_valve!;
      expect(submit.mock.calls.at(-1)![0].command).toMatchObject({ operation: NativeOperation.Valve,
        params: { pulse_width_us: configuration.dispense_us, settle_ms: configuration.settle_ms } });
      expect(env.current().device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known,
        valve: { output_us: { knowledge: StateCertainty.Known, value: configuration.dispense_us } } });
      expect(env.current().device.value.resources).toEqual(valveBefore.current.device.value.resources);
      const target = ValidatedTaskDefinition.create(env.current().task)!.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 });
      expect([env.current().device.value.resources.X.position.value, env.current().device.value.resources.Y.position.value,
        env.current().device.value.resources.Z.position.value]).toEqual([target.x_steps, target.y_steps, target.z_steps]);
      expect(env.writer.readTitrationRefill(env.request.request_id)).toEqual(history);
      expect(env.writer.readTitrationSegment(env.seed.first_input.request.request_id)).toEqual(firstSegment);
      expect(env.writer.readLatestVisionWindow(env.current().task.entity_id)).toEqual(env.window);
      const finished = capture(env), oldRequest = { ...segmentExecutionRequest(env.window), request: env.request };
      expect((await env.writer.reserveTitrationSegment(env.session, env.binding_id,
        segmentWriteInput(oldRequest, Math.max(Date.now(), Date.parse(finished.current.task.value.updated_at))))).status).toBe(WriteStatus.Rejected);
      expect(visionObservationViews(env)).toEqual(finished.current); expect(env.files.bytes.equals(finished.bytes)).toBe(true);
      await verifyRefillWindow(env, valveRequest.execution_identity.operation_id);
      for (const entry of tamperedPrefixes) rejectTamperedReplay(env, entry.forged, entry.prefix);
    } finally { unsubscribe(); submit.mockRestore(); }
  }, 120000);

  it("真实阶段context只在副本拒绝提前准备、错误补取phase/预算/目标，名义量用交叉乘比较", () => {
    for (const stage of [TransferStage.Lift, TransferStage.Move, TransferStage.Lower, TransferStage.Valve, TransferStage.Pump, TransferStage.LiftAfter]) {
      const original = input(source(stage)), before = structuredClone(original);
      expect(() => TitrationTargetContext.create(original)).toThrow(); expect(original).toEqual(before);
    }
    const cases = [
      { prefix: source(TransferStage.Done), create: (value: ReturnType<typeof input>) => TitrationTargetContext.create(value), wrongStage: RefillStage.Target },
      ...[TransferStage.Lift, TransferStage.Move, TransferStage.Lower].map(stage => ({ prefix: saved(stage),
        create: (value: ReturnType<typeof input>) => TitrationTargetPositionContext.create(value), wrongStage: RefillStage.LiftAfter })),
      { prefix: saved(TransferStage.Valve), create: (value: ReturnType<typeof input>) => TitrationDispenseValveContext.create(value), wrongStage: RefillStage.Target },
    ];
    for (const entry of cases) {
      const original = input(entry.prefix), before = structuredClone(original); expect(() => entry.create(original)).not.toThrow();
      const edits = [
        (value: typeof original) => Reflect.set(parent(value.task), "refill_stage", entry.wrongStage),
        (value: typeof original) => Reflect.set(parent(value.task).refill_request!, "phase", RefillRequestPhase.Ready),
        (value: typeof original) => Reflect.set(parent(value.task), "used_steps", "5"),
        (value: typeof original) => { Reflect.set(parent(value.task), "used_steps", "24"); Reflect.set(value.task.value.budgets[0]!, "used_steps", "24"); },
        (value: typeof original) => { Reflect.set(parent(value.task), "reserved_steps", "1"); Reflect.set(value.task.value.budgets[0]!, "reserved_steps", "1"); },
      ];
      for (const edit of edits) { const copy = structuredClone(original); edit(copy); expect(() => entry.create(copy)).toThrow(); }
      expect(original).toEqual(before); expectReplay(runtime, entry.prefix);
    }
    for (const stage of [TransferStage.Lift, TransferStage.Move, TransferStage.Lower, TransferStage.Valve]) {
      const copy = structuredClone(input(saved(stage))); Reflect.set(parent(copy.task).transfer_progress!.location, "tube_id", 1);
      const create = stage === TransferStage.Valve ? TitrationDispenseValveContext.create : TitrationTargetPositionContext.create;
      expect(() => create(copy)).toThrow();
    }
    const pump = TitrationIntakePumpContext.create(input(source(TransferStage.Pump)));
    expect(BigInt(pump.amount.numerator)).toBe(4997600n * BigInt(pump.amount.denominator));
    expect(BigInt(pump.contents_after.numerator) * 2n).toBe(9996001n * BigInt(pump.contents_after.denominator));
    const done = input(source(TransferStage.Done)), doneBefore = structuredClone(done);
    for (const node of [parent(done.task).node_id, parent(done.task).transfer_progress!.node_id]) {
      expect(() => prepareTitrationTargetCommit(done, { ...preparationIdentity(source(TransferStage.Done)), transfer_node_id: node })).toThrow();
    }
    expect(done).toEqual(doneBefore);
  });

  it("真实排液阀预留正式恢复保留Refilling和4步预算历史，旧成功结算及目标准备拒绝", async () => {
    const env = runtime, prefix = reservedValve, settlement = valveSettlement;
    if (!prefix || !settlement || !prepareCandidate) throw new Error("Actual durable refill valve reservation and candidates required.");
    expect(parent(prefix.current.task)).toMatchObject({ stage: TitrationStage.Refill, refill_stage: RefillStage.DispenseValve,
      used_steps: "4", reserved_steps: "0", dose_epoch: null, refill_request: { phase: RefillRequestPhase.Refilling },
      transfer_progress: { stage: TransferStage.Valve, pending_unit_id: expect.any(String) } });
    expect(prefix.current.task.value.inflight_unit).toMatchObject({ next_progress: { stage: TitrationStage.Refill, refill_stage: RefillStage.Done,
      refill_request: { phase: RefillRequestPhase.Ready }, transfer_progress: { stage: TransferStage.Done } } });
    expectReplay(env, prefix);
    const replay = replayVisionObservation(env, prefix.bytes, 2), files = new MemoryJournalFiles(), segment = randomUUID();
    const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, storage_epoch: 2,
      last_durable_boundary: replay.status().last_verified_boundary, service_instance_id: randomUUID(), segment_id: segment,
      enable_simulation_commits: true, recovery_source: replay.finalizeForRecovery() });
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(),
      now_ms: Math.max(Date.now(), Date.parse(prefix.current.task.value.updated_at)) + 10000 })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(prefix.current.task.entity_id)!, device = writer.readDevice(prefix.current.device.entity_id)!, bytes = Buffer.from(files.bytes);
    expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: prefix.current.task.value.budgets,
      progress: { stage: TitrationStage.Refill, refill_stage: RefillStage.DispenseValve, used_steps: "4", reserved_steps: "0", dose_epoch: null,
        vision_session_id: parent(prefix.current.task).vision_session_id, refill_request: { phase: RefillRequestPhase.Refilling } } });
    expect(task.value.acceptance_resources).toEqual(prefix.current.task.value.acceptance_resources); expect(task.value.snapshot).toEqual(prefix.current.task.value.snapshot);
    expect(device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Unknown,
      candidate: { value: prefix.current.device.value.liquid_path.syringe_contents.value } });
    for (const inventory of inventories(prefix)) expect(writer.readInventory(inventory.entity_id)).toEqual(inventory);
    expect(writer.readTitrationRefill(env.request.request_id)).toEqual(replay.readTitrationRefill(env.request.request_id));
    expect(writer.readTitrationSegment(env.seed.first_input.request.request_id)).toEqual(replay.readTitrationSegment(env.seed.first_input.request.request_id));
    expect(writer.readLatestVisionWindow(task.entity_id)).toEqual(replay.readLatestVisionWindow(task.entity_id));
    for (const stale of [settlement, { ...prepareCandidate, commit_id: randomUUID() }]) expect((await writer.commit(stale)).status).toBe(WriteStatus.Rejected);
    expect(writer.readTask(task.entity_id)).toEqual(task); expect(writer.readDevice(device.entity_id)).toEqual(device); expect(files.bytes.equals(bytes)).toBe(true);
    const recovered = replayVisionObservation(env, prefix.bytes, 2);
    for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) recovered.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(recovered.readTask(task.entity_id)).toEqual(task); expect(recovered.readDevice(device.entity_id)).toEqual(device);
    for (const inventory of inventories(prefix)) expect(recovered.readInventory(inventory.entity_id)).toEqual(inventory);
    expect(recovered.readTitrationRefill(env.request.request_id)).toEqual(writer.readTitrationRefill(env.request.request_id));
  });
});
