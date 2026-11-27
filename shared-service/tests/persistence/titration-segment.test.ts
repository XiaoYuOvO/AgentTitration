import { journalRecords } from "../fixtures/journal-records.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ObservationKind, TransportPhase, WriteOutcome, WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, SimulationEffectOperation, SimulationTitrationSegmentDraftSchema, SimulationTitrationSegmentRecordSchema } from "../../../contracts/src/simulation-commit.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { TitrationDoseDriver, TitrationDoseStatus } from "../../src/application/tasks/titration/titration-dose-driver.js";
import { cancelPausedTitration } from "../../src/application/tasks/core/cancel-paused-titration.js";
import { TitrationSegmentExecutionCode, TitrationSegmentExecutionStatus as Status } from "../../src/application/tasks/titration/titration-segment-execution.js";
import { titrationSegmentEffectDraft } from "../../src/application/tasks/titration/titration-segment-effect-draft.js";
import { TitrationSegmentExecutor } from "../../src/application/tasks/titration/titration-segment-executor.js";
import { TitrationVisionSession } from "../../src/application/tasks/titration/titration-vision-session.js";
import { WaterPumpExecutionCode as Code } from "../../src/application/tasks/primitives/index.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { decodeNativeResult } from "../../src/infrastructure/device/native-result.js";
import { JournalReplayStatus } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { DeviceTicketStatus, FrameKind, SendAuthorizationMode } from "../../src/ports/device.js";
import type { DeviceEvidence } from "../../src/ports/device.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { segmentParent } from "../fixtures/titration-segment.js";
import { restoreSegmentWindow, segmentExecutionRequest, segmentReservationDraft, segmentWriteInput, titrationSegmentRuntime } from "../fixtures/titration-segment-runtime.js";
import { createVisionObservationSession, replayVisionObservation, visionObservationGate, visionObservationViews } from "../fixtures/vision-ready-observation.js";
import type { VisionObservationJournal } from "../fixtures/vision-ready-observation.js";
import { recordVisionWindowReady, rehashVisionWindowRecord, visionWindowBlockingFact, visionWindowIdentity } from "../fixtures/vision-window.js";

type Runtime = Awaited<ReturnType<typeof titrationSegmentRuntime>>;
const runtimes: Runtime[] = [];
const syncFault = { operation: "sync", phase: "flush", code: "segment_sync_fault", platform_code: null,
  message: "Injected segment sync failure.", write_outcome: WriteOutcome.Uncertain };
function records(bytes: Buffer): Record<string, unknown>[] { return journalRecords(bytes); }
function lastRecord(env: Pick<VisionObservationJournal, "files">) { return records(env.files.bytes).at(-1)!; }
function expectForeignSegmentEvidenceRejected(env: Runtime, operation_id: string, reserveSeq: number, settleSeq: number) {
  const lines = env.files.bytes.toString("utf8").trimEnd().split("\n"), foreign = randomUUID();
  const replay = replayVisionObservation(env, Buffer.from(lines.slice(0, reserveSeq).join("\n") + "\n"));
  let foreignFacts = 0;
  for (const line of lines.slice(reserveSeq, settleSeq)) {
    let record = JSON.parse(line);
    const terminal = record.record_seq === settleSeq;
    if (!terminal && record.correlation.operation_id === operation_id) {
      record = JSON.parse(line.replaceAll(env.service_instance_id, foreign));
      foreignFacts++;
    }
    const before = replay.status().last_verified_boundary;
    record.prev_record_hash = before!.record_hash;
    const encoded = rehashVisionWindowRecord(record);
    if (terminal) {
      expect(foreignFacts).toBe(3);
      expect(() => replay.consumeLine(encoded, env.segment)).toThrow();
      expect(replay.status()).toMatchObject({ status: JournalReplayStatus.Rejected, last_verified_boundary: before });
    } else replay.consumeLine(encoded, env.segment);
  }
}
function expectReplay(env: VisionObservationJournal) {
  const replay = replayVisionObservation(env), current = visionObservationViews(env);
  expect(replay.readTask(current.task.entity_id)).toEqual(current.task); expect(replay.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) {
    if (!inventory) throw new Error("Inventory required.");
    expect(replay.readInventory(inventory.entity_id)).toEqual(inventory);
  }
  expect(replay.status().last_verified_boundary).toEqual(env.writer.status().last_durable_boundary);
  return replay;
}
async function setup() { return restoreSegmentWindow(runtimes[0]!.seed); }
function expectReserved(env: VisionObservationJournal, request_id: string) {
  const saved = env.writer.readTitrationSegment(request_id);
  if (!saved) throw new Error("Published segment reservation required.");
  const current = env.current(), parent = segmentParent(current);
  expect(current.task).toEqual(saved.reserve.commit.changes[0].replacement); expect(current.device).toEqual(saved.reserve.commit.changes[1].replacement);
  expect(current.task.value.budgets[0]).toMatchObject({ used_steps: "0", reserved_steps: "4" });
  expect(parent).toMatchObject({ dose_epoch: null, used_steps: "0", reserved_steps: "4", active_segment: { request_id, reserved_steps: "4" } });
  expect(current.task.value.inflight_unit).not.toBeNull(); expect(saved.settle).toBeNull();
  expect(current.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
  return saved;
}

describe("滴定有限段持久化与真实派发", () => {
  beforeAll(async () => { for (const completed of [false, true]) runtimes.push(await titrationSegmentRuntime(completed)); }, 120000);
  afterAll(async () => { for (const env of runtimes) { env.session.release(env.binding_id); await env.port.close(); } });

  it.each([false, true])("真实Worker完成4步有限段，精确预算、余量、库存及整链重放，同req更换内部身份零新发送（完整取液=%s）", async completed => {
    const env = runtimes[Number(completed)]!, before = visionObservationViews(env), input = env.request(), parent = segmentParent(before);
    const result = await new TitrationSegmentExecutor(env.options).execute(env.session, env.binding_id, input);
    expect(result.status).toBe(Status.Succeeded);
    const current = env.current(), after = segmentParent(current), saved = env.writer.readTitrationSegment(input.request.request_id)!;
    expect(current.task.value.budgets[0]).toMatchObject({ budget_nl: parent.budget_nl, used_steps: "4", reserved_steps: "0" });
    expect(after).toMatchObject({ stage: TitrationStage.Vision, used_steps: "4", reserved_steps: "0", dose_epoch: null,
      active_segment: null, pending_unit_id: null, node_index: parent.node_index + 1, transfer_progress: { stage: TransferStage.Done } });
    expect(current.task.value.inflight_unit).toBeNull();
    const originalPosition = before.device.value.resources.SYRINGE.position;
    if (originalPosition.knowledge !== StateCertainty.Known) throw new Error("Known syringe position required.");
    expect(current.device.value.resources.SYRINGE.position).toMatchObject({ knowledge: StateCertainty.Known, value: originalPosition.value - 4 });
    const previous = before.device.value.liquid_path.syringe_contents, contents = current.device.value.liquid_path.syringe_contents;
    if (previous.knowledge !== StateCertainty.Known || contents.knowledge !== StateCertainty.Known) throw new Error("Known syringe contents required.");
    const volume = previous.value.volume_nl, remaining = contents.value.volume_nl;
    expect(BigInt(remaining.numerator) * BigInt(volume.denominator)).toBe((BigInt(volume.numerator) - 100n * BigInt(volume.denominator)) * BigInt(remaining.denominator));
    expect(visionObservationViews(env).inventories).toEqual(before.inventories);
    expect(saved.settle?.receipt).toEqual("receipt" in result ? result.receipt : null);
    expect(saved.reserve.commit.correlation.pico_request_id).toBeUndefined(); expect(saved.settle?.commit.correlation.pico_request_id).toBeTypeOf("number");
    expect(saved.settle?.commit.payload.request).toEqual(input.request);
    if (!completed) expectForeignSegmentEvidenceRejected(env, input.execution_identity.operation_id,
      saved.reserve.receipt.record_seq, saved.settle!.receipt.record_seq);
    const chain = records(env.files.bytes).filter(record => (record.correlation as { operation_id?: string }).operation_id === input.execution_identity.operation_id);
    expect(chain.map(record => record.event_type)).toEqual([JournalEventType.EffectCommitted, JournalEventType.SendIntent,
      JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation, JournalEventType.EffectCommitted]);
    expect(chain[3]).toMatchObject({ payload: { observation: { kind: ObservationKind.Terminal, result: { operation: NativeOperation.PumpMove,
      result_code: TerminalCode.Ok, effect: Effect.Full, payload: { requested_steps: -4, sent_steps: -4, board_delta: -4 } } } } });
    const bytes = Buffer.from(env.files.bytes), calls = env.files.calls.length;
    const repeated = { ...input, execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID() };
    expect(await new TitrationSegmentExecutor(env.options).execute(env.session, env.binding_id, repeated)).toEqual(result);
    expect((await new TitrationSegmentExecutor(env.options).execute(env.session, env.binding_id,
      { ...repeated, request: { ...input.request, volume_ml: 0.0002 } })).status).toBe(Status.Rejected);
    expect((await new TitrationSegmentExecutor(env.options).execute(env.session, env.binding_id, env.request())).status).toBe(Status.Rejected);
    expect(env.files.bytes).toEqual(bytes); expect(env.files.calls).toHaveLength(calls);
    const replay = expectReplay(env); expect(replay.readTitrationSegment(input.request.request_id)).toEqual(saved);
    const copy = env.writer.readTitrationSegment(input.request.request_id)!; Reflect.set(copy.reserve.commit.payload.request, "volume_ml", 1);
    expect(env.writer.readTitrationSegment(input.request.request_id)).toEqual(saved);
  }, 30000);

  it.each([false, true])("已登记运动与 ABORT 双回执只结算一次并可重放，Pico 在发板前中止=%s", async stoppedBeforeBoardSend => {
    const env = await titrationSegmentRuntime(false, "1151", 450);
    const before = visionObservationViews(env), stage = segmentReservationDraft(env, env.request(0.0004));
    const { unit, resources } = stage.reservation, { correlation } = stage.draft;
    const controlId = randomUUID(), controlCorrelation = { ...correlation, operation_id: controlId };
    const observations = new Map<string, DeviceEvidence>();
    const unsubscribe = env.port.observe(evidence => {
      if (evidence.operation_id !== null && evidence.observation.kind === ObservationKind.Terminal) observations.set(evidence.operation_id, evidence);
    });
    try {
      expect((await env.writer.reserveTitrationSegment(env.session, env.binding_id, stage.write)).status).toBe(WriteStatus.Durable);
      const { snapshot_refs } = env.options;
      const move = env.port.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command, correlation,
        resources, member_effects: unit.member_effects, snapshot_refs, reservation_commit_ids: [stage.draft.commit_id], target_operation_id: null });
      const registered = await move.registered;
      if (registered.status !== DeviceTicketStatus.Registered) throw new Error("Expected registered PMOVE.");
      expect((await env.policy.recordRegistered(registered, correlation)).status).toBe(WriteStatus.Durable);
      await new Promise(resolve => setTimeout(resolve, 120));
      const stop = env.port.submit({ operation_id: controlId, unit_id: null, correlation: controlCorrelation,
        resources: [], member_effects: [], snapshot_refs, reservation_commit_ids: [], target_operation_id: unit.operation_id,
        command: { operation: NativeOperation.Abort, params: { target_id: registered.pico_request_id } } });
      const stopRegistered = await stop.registered;
      if (stopRegistered.status !== DeviceTicketStatus.Registered) throw new Error("Expected registered ABORT.");
      expect((await env.policy.recordRegistered(stopRegistered, controlCorrelation)).status).toBe(WriteStatus.Durable);
      const terminal = await move.terminal;
      await stop.terminal;
      if (terminal.status !== DeviceTicketStatus.Terminal || terminal.result.operation !== NativeOperation.PumpMove || terminal.result.result_code !== TerminalCode.Aborted) {
        throw new Error("Expected ABORTED PMOVE.");
      }
      const delta = terminal.result.payload.board_delta;
      expect(delta).toBeLessThan(0);
      expect(delta).toBeGreaterThan(-16);
      let targetEvidence = observations.get(unit.operation_id)!, stopEvidence = observations.get(controlId)!;
      if (stoppedBeforeBoardSend) {
        const stopped = stopEvidence.observation;
        if (stopped.kind !== ObservationKind.Terminal || stopped.result.operation !== NativeOperation.Abort || stopped.result.result_code !== TerminalCode.Ok) throw new Error("Expected ABORT confirmation.");
        const version = stopped.result.payload.resource_version, steps = unit.command.params.delta_steps;
        const originalData = `NONE,N,SW,${version},${steps},0,0`;
        const stopData = `NONE,F,BOARD,${registered.pico_request_id},${stopped.result.payload.state_version},IDLE,SYRINGE,${version},NOT_SENT,CONFIRMED,${steps},0,TERMINAL,ABORTED;${originalData}`;
        const target = decodeNativeResult(NativeOperation.PumpMove, { kind: FrameKind.R, id: registered.pico_request_id, code: TerminalCode.Aborted, data: originalData });
        const stop = decodeNativeResult(NativeOperation.Abort, { kind: FrameKind.R, id: stopRegistered.pico_request_id, code: TerminalCode.Ok, data: stopData });
        if (!target.ok || !stop.ok) throw new Error("Invalid paired Pico results.");
        targetEvidence = { ...targetEvidence, observation: { kind: ObservationKind.Terminal, result: target.result } };
        stopEvidence = { ...stopEvidence, observation: { kind: ObservationKind.Terminal, result: stop.result } };
      }
      const preparedTarget = env.policy.prepareObservation(targetEvidence, correlation);
      const preparedStop = env.policy.prepareObservation(stopEvidence, controlCorrelation);
      if (!preparedTarget.prepared || !preparedStop.prepared) throw new Error("Expected linked stop facts.");
      const current = { ...env.current(), now_ms: Date.now() };
      const binding = { unit_id: unit.unit_id, operation_id: unit.operation_id,
        service_instance_id: env.service_instance_id, communication_generation: registered.communication_generation, pico_request_id: registered.pico_request_id };
      const commit_id = stage.input.settle_commit_id;
      const beforeWrites = env.files.calls.length;
      const result = await env.writer.settleTitrationSegmentBatch(env.session, env.binding_id, {
        original: preparedTarget.observation, control: preparedStop.observation,
        buildSettle: ({ original, control }) => {
          if (!control) throw new Error("Expected independent ABORT observation.");
          if (stoppedBeforeBoardSend) {
            const inconsistent = structuredClone({ original, control });
            const target = inconsistent.original.fact.observation, stop = inconsistent.control.fact.observation;
            if (target.kind !== ObservationKind.Terminal || target.result.operation !== NativeOperation.PumpMove || target.result.result_code !== TerminalCode.Aborted
              || stop.kind !== ObservationKind.Terminal || stop.result.operation !== NativeOperation.Abort || stop.result.result_code !== TerminalCode.Ok
              || !("payload" in stop.result.payload.target_data)) throw new Error("Expected paired Pico results.");
            Reflect.set(target.result.payload, "sent_steps", unit.command.params.delta_steps);
            Reflect.set(stop.result.payload.target_data.payload, "sent_steps", unit.command.params.delta_steps);
            expect(() => stage.reservation.settleAbort(current, binding, inconsistent, commit_id)).toThrow("invalid_fact");
          }
          const transition = stage.reservation.settleAbort(current, binding, { original, control }, commit_id);
          return titrationSegmentEffectDraft(transition, { ...stage.draft.payload, commit_id,
            execution_identity: stage.input.execution_identity, communication_generation: binding.communication_generation,
            pico_request_id: binding.pico_request_id, now_ms: current.now_ms });
        },
      });
      expect(result.status).toBe(WriteStatus.Durable);
      expect(env.files.calls.slice(beforeWrites)).toEqual(["append", "sync"]);
      const draft = env.writer.readTitrationSegment(stage.input.request.request_id)!.settle!.commit;
      expect((await env.writer.commit({ ...draft, input_event_ids: [...draft.input_event_ids].reverse() })).status).toBe(WriteStatus.Rejected);
      const steps = stoppedBeforeBoardSend ? 0 : Math.abs(delta!);
      expect(env.current().task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: String(steps), reserved_steps: "0" }],
        progress: { used_steps: String(steps), reserved_steps: "0", dose_epoch: null, active_segment: null } });
      expect(env.current().device.value).toMatchObject({ resources: { SYRINGE: { position: { value: 100 - steps } } },
        liquid_path: { syringe_contents: { value: { volume_nl: { numerator: String(1151 - 50 * steps), denominator: "2" } } } } });
      expect(visionObservationViews(env).inventories).toEqual(before.inventories);
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted);
      expectReplay(env);
    } finally { unsubscribe(); env.session.release(env.binding_id); await env.port.close(); }
  }, 60000);

  it.each([false, true])("执行器按登记或自然完成的实际顺序处理急刹（原段先完成=%s）", async natural => {
    const env = await titrationSegmentRuntime(false, "1151", 350), input = env.request(0.0004);
    const controlId = randomUUID(), brake = new AbortController();
    try {
      let observed = false;
      env.files.beforeSync = async () => {
        if (!natural) {
          const record = lastRecord(env), correlation = record.correlation as { operation_id?: string };
          if (correlation.operation_id === input.execution_identity.operation_id && record.event_type === JournalEventType.ProtocolRegistered) brake.abort();
          return;
        }
        if (!observed && records(env.files.bytes).some(record => record.event_type === JournalEventType.DeviceObservation
          && (record.correlation as { operation_id?: string }).operation_id === input.execution_identity.operation_id)) {
          observed = true;
          brake.abort();
        }
      };
      const result = await new TitrationSegmentExecutor({ ...env.options, next_id: () => controlId })
        .execute(env.session, env.binding_id, input, { signal: brake.signal });
      expect(result.status).toBe(Status.Succeeded);
      const saved = env.writer.readTitrationSegment(input.request.request_id);
      expect(saved?.settle?.commit.input_event_ids).toHaveLength(natural ? 1 : 2);
      const control = records(env.files.bytes).filter(record => (record.correlation as { operation_id?: string }).operation_id === controlId);
      expect(control.map(record => record.event_type)).toEqual(natural ? [] :
        [JournalEventType.SendIntent, JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation]);
      expect(segmentParent(env.current())).toMatchObject({ reserved_steps: "0", active_segment: null, dose_epoch: null });
      if (natural) expect(segmentParent(env.current()).used_steps).toBe("16");
      expectReplay(env);
    } finally { env.session.release(env.binding_id); await env.port.close(); }
  }, 60000);

  it("预留刷盘期间收到急刹时按零步结算，且拒绝该段的迟到发送意图", async () => {
    const env = await titrationSegmentRuntime(false), input = env.request(), brake = new AbortController();
    const before = env.current();
    try {
      env.files.beforeSync = async () => {
        const record = lastRecord(env), correlation = record.correlation as { operation_id?: string };
        if (correlation.operation_id === input.execution_identity.operation_id && record.event_type === JournalEventType.EffectCommitted) brake.abort();
      };
      const actor = new TitrationSegmentExecutor(env.options);
      const result = await actor.execute(env.session, env.binding_id, input, { signal: brake.signal });
      expect(result.status).toBe(Status.Succeeded);
      const saved = env.writer.readTitrationSegment(input.request.request_id)!;
      expect(saved.settle?.commit.input_event_ids).toEqual([saved.reserve.receipt.event_id]);
      expect(saved.settle?.commit.correlation.pico_request_id).toBeUndefined();
      expect(env.current().task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "0", reserved_steps: "0" }],
        progress: { dose_epoch: null, active_segment: null } });
      expect(env.current().device.value.resources.SYRINGE).toEqual(before.device.value.resources.SYRINGE);
      expect(env.current().device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      const { operation_id, unit_id, communication_generation } = saved.reserve.commit.correlation;
      const unit = saved.reserve.commit.changes[0].replacement.value.inflight_unit!;
      const intent = { operation_id, unit_id, communication_generation, pico_request_id: 500, command: unit.command,
        frame: "test", resources: [], member_effects: unit.member_effects, snapshot_refs: env.options.snapshot_refs,
        reservation_commit_ids: [saved.reserve.commit.commit_id], target_operation_id: null };
      expect(await env.writer.recordFact({ event_type: JournalEventType.SendIntent, correlation: saved.reserve.commit.correlation, payload: intent })).toMatchObject({ status: WriteStatus.Rejected });
      expect(records(env.files.bytes).filter(record => (record.correlation as { operation_id?: string }).operation_id === operation_id)
        .map(record => record.event_type)).toEqual([JournalEventType.EffectCommitted, JournalEventType.EffectCommitted]);
      const replacement = await recordVisionWindowReady(env, randomUUID());
      try {
        const bytes = Buffer.from(env.files.bytes), current = visionObservationViews(env);
        const identity = { ...visionWindowIdentity(), now_ms: Date.parse(current.task.value.updated_at) };
        expect((await env.writer.openNextVisionWindow(env.session, env.binding_id, input.request.request_id, identity)).status).toBe(WriteStatus.Rejected);
        expect(env.files.bytes).toEqual(bytes); expect(visionObservationViews(env)).toEqual(current);
      } finally { replacement.session.release(replacement.request.binding_id); }
      expectReplay(env);
    } finally { env.session.release(env.binding_id); await env.port.close(); }
  }, 60000);

  it.each([null, "next-generation"])("段预留后 Pico 代次变为 %s，保留已排剂量、零步释放并可取消，重复请求复用结算", async replacement => {
    const env = await titrationSegmentRuntime(false, "1150");
    try {
      const driver = new TitrationDoseDriver({ ...env.options, store: env.writer, next_id: randomUUID });
      const first = await driver.execute(env, env.request().request);
      if (first.status !== TitrationDoseStatus.Segment) throw new Error("First dose must be delivered.");
      const before = visionObservationViews(env), request = segmentExecutionRequest(first.window).request;
      const snapshot = env.port.snapshot.bind(env.port);
      let expired = false;
      env.port.snapshot = () => expired ? { ...snapshot(), communication_generation: replacement } : snapshot();
      env.files.beforeSync = async () => { expired = true; };
      const paused = await driver.execute(env, request);
      expect(paused).toMatchObject({ status: TitrationDoseStatus.Controlled, task_status: TaskStatus.Paused });
      const saved = env.writer.readTitrationSegment(request.request_id)!, task = env.current().task;
      expect(saved.settle?.commit.input_event_ids).toEqual([saved.reserve.receipt.event_id]);
      expect(task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "4", reserved_steps: "0" }],
        pause: { reason: PauseReason.DeviceNotReady, allowed_operations: [TaskAllowedOperation.Cancel] },
        progress: { used_steps: "4", reserved_steps: "0", active_segment: null, dose_epoch: null, endpoint: null } });
      expect(visionObservationViews(env).inventories).toEqual(before.inventories);
      expect(env.current().device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
      const history = records(env.files.bytes).filter(r => (r.correlation as { operation_id?: string }).operation_id === saved.reserve.commit.correlation.operation_id);
      expect(history.map(r => r.event_type)).toEqual([JournalEventType.EffectCommitted, JournalEventType.EffectCommitted]);
      const original = Buffer.from(env.files.bytes);
      expect(await driver.execute(env, request)).toMatchObject({ status: TitrationDoseStatus.Historical, receipt: saved.settle!.receipt });
      expect(env.files.bytes).toEqual(original);
      expect(expectReplay(env).readTitrationSegment(request.request_id)).toEqual(saved);
      const cancel = cancelPausedTitration(task, task.value.task_version, { now_ms: Date.parse(task.value.updated_at) + 1,
        commit_id: randomUUID(), correlation: { operation_id: randomUUID(), purpose: ClientPurpose.Management, session_id: randomUUID(), request_id: randomUUID() } });
      expect((await env.writer.commit(cancel)).status).toBe(WriteStatus.Durable);
      expect(env.current().task.value.status).toBe(TaskStatus.Cancelled);
      expectReplay(env);
    } finally { env.session.release(env.binding_id); await env.port.close(); }
  }, 60000);

  it("通用Reserve DTO、伪造原型及可覆盖实例读取均不能授权，旧窗口请求拒绝", async () => {
    const env = await setup(), stage = segmentReservationDraft(env), before = visionObservationViews(env), bytes = Buffer.from(env.files.bytes);
    try {
      expect(createValidator(SimulationTitrationSegmentDraftSchema)(stage.draft).valid).toBe(true);
      expect((await env.writer.commit(stage.draft)).status).toBe(WriteStatus.Rejected);
      const forged = Object.setPrototypeOf({ connectedBinding: () => env.window.commit.payload.binding }, TitrationVisionSession.prototype);
      const idle = createVisionObservationSession(env);
      Reflect.set(idle.session, "connectedBinding", () => env.window.commit.payload.binding);
      for (const session of [forged, idle.session, stage.draft])
        expect((await env.writer.reserveTitrationSegment(session as TitrationVisionSession, env.binding_id, stage.write)).status).toBe(WriteStatus.Rejected);
      const old = { ...stage.write, request: { ...stage.write.request, dose_epoch: randomUUID() } };
      expect((await env.writer.reserveTitrationSegment(env.session, env.binding_id, old)).status).toBe(WriteStatus.Rejected);
      env.vision.disconnect(); Reflect.set(env.session, "connectedBinding", () => env.window.commit.payload.binding);
      expect((await env.writer.reserveTitrationSegment(env.session, env.binding_id, stage.write)).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes); expect(visionObservationViews(env)).toEqual(before);
      expect(env.writer.readTitrationSegment(stage.input.request.request_id)).toBeNull();
    } finally { env.session.release(env.binding_id); }
  });

  it("历史未结算同req先鉴权再返回原Pending，Task改变后也不重建候选或submit", async () => {
    const env = await setup(), stage = segmentReservationDraft(env);
    try {
      const result = await env.writer.reserveTitrationSegment(env.session, env.binding_id, stage.write);
      if (result.status !== WriteStatus.Durable) throw new Error("Durable reserve required.");
      const original = runtimes[0]!, bytes = Buffer.from(env.files.bytes), calls = env.files.calls.length;
      let submitted = 0;
      const actor = new TitrationSegmentExecutor({ ...original.options, store: env.writer,
        device: { ...original.options.device, submit() { submitted++; throw new Error("Duplicate submit."); },
          snapshot: () => { throw new Error("Duplicate snapshot."); }, observe: () => { throw new Error("Duplicate observe."); },
          withdraw: original.port.withdraw.bind(original.port), synchronize: original.port.synchronize.bind(original.port), close: original.port.close.bind(original.port) } });
      const repeated = { ...stage.input, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() } };
      expect(await actor.execute(env.session, env.binding_id, repeated)).toEqual({ status: Status.Pending, receipt: result.receipt });
      expect(submitted).toBe(0); expect(env.files.bytes).toEqual(bytes); expect(env.files.calls).toHaveLength(calls); expectReserved(env, stage.input.request.request_id);
      env.session.release(env.binding_id);
      expect((await actor.execute(env.session, env.binding_id, repeated)).status).toBe(Status.Rejected);
    } finally { env.session.release(env.binding_id); }
  });

  it("Reserve队列等待期间释放或断开，追加前拒绝且不产生发送意图", async () => {
    for (const disconnect of [false, true]) {
      const env = await setup(), stage = segmentReservationDraft(env), before = visionObservationViews(env);
      const entered = visionObservationGate(), released = visionObservationGate(), calls = env.files.calls.length;
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const blocker = env.writer.recordFact(visionWindowBlockingFact(env, runtimes[0]!.seed));
      let pending: ReturnType<AuthoritativeJournalStore["reserveTitrationSegment"]> | undefined;
      try {
        await Promise.race([entered.promise, blocker.then(() => { throw new Error("Queue blocker missed sync."); })]);
        pending = env.writer.reserveTitrationSegment(env.session, env.binding_id, stage.write);
        if (disconnect) env.vision.disconnect(); else env.session.release(env.binding_id);
        released.release(); expect((await blocker).status).toBe(WriteStatus.Durable); expect((await pending).status).toBe(WriteStatus.Rejected);
        expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]); expect(visionObservationViews(env)).toEqual(before);
        expect(env.writer.readTitrationSegment(stage.input.request.request_id)).toBeNull(); expectReplay(env);
      } finally { released.release(); await blocker; if (pending) await pending; env.session.release(env.binding_id); }
    }
  });

  it("首个Reserve刷盘期间同req更换内部身份的并发重试返回原回执且只预留一次", async () => {
    const env = await setup(), stage = segmentReservationDraft(env), calls = env.files.calls.length;
    const entered = visionObservationGate(), released = visionObservationGate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const first = env.writer.reserveTitrationSegment(env.session, env.binding_id, stage.write);
    let second: ReturnType<AuthoritativeJournalStore["reserveTitrationSegment"]> | undefined;
    try {
      await Promise.race([entered.promise, first.then(() => { throw new Error("Reserve missed sync."); })]);
      second = env.writer.reserveTitrationSegment(env.session, env.binding_id, { ...stage.write, commit_id: randomUUID(),
        execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() } });
      released.release(); const original = await first, repeated = await second;
      if (original.status !== WriteStatus.Durable) throw new Error("Durable original reserve required.");
      expect(repeated).toEqual({ status: WriteStatus.AlreadyCommitted, commit_id: stage.write.commit_id, receipt: original.receipt });
      expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]);
      expectReserved(env, stage.input.request.request_id); expectReplay(env);
    } finally { released.release(); await first; if (second) await second; env.session.release(env.binding_id); }
  });

  it("Reserve同步成功前不发布实体或索引，成功后同req保留唯一4步占用", async () => {
    const env = await setup(), stage = segmentReservationDraft(env), before = visionObservationViews(env), status = env.writer.status();
    const entered = visionObservationGate(), released = visionObservationGate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = env.writer.reserveTitrationSegment(env.session, env.binding_id, stage.write);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Reserve missed sync."); })]);
      expect(visionObservationViews(env)).toEqual(before); expect(env.writer.readTitrationSegment(stage.input.request.request_id)).toBeNull();
      expect(env.writer.status().last_durable_boundary).toEqual(status.last_durable_boundary);
      released.release(); const result = await pending; expect(result.status).toBe(WriteStatus.Durable);
      const saved = expectReserved(env, stage.input.request.request_id); expectReplay(env);
      expect(await env.writer.reserveTitrationSegment(env.session, env.binding_id, { ...stage.write, commit_id: randomUUID(),
        execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() } })).toEqual({ status: WriteStatus.AlreadyCommitted,
        commit_id: stage.input.reserve_commit_id, receipt: saved.reserve.receipt });
    } finally { released.release(); await pending; env.session.release(env.binding_id); }
  });

  it("同实例仅允许一个active，Reserve刷盘期间断连后原型复核阻止submit并保留占用", async () => {
    const env = await setup(), input = segmentReservationDraft(env).input, original = runtimes[0]!;
    const entered = visionObservationGate(), released = visionObservationGate();
    let submitted = 0;
    const actor = new TitrationSegmentExecutor({ ...original.options, store: env.writer,
      authorization: () => ({ mode: SendAuthorizationMode.Normal, storage_epoch: env.writer.status().storage_epoch }),
      device: { submit() { submitted++; throw new Error("Disconnected submit."); },
        snapshot: () => ({ communication_generation: env.current().device.value.communication_generation, system: null }),
        observe: original.port.observe.bind(original.port), withdraw: original.port.withdraw.bind(original.port),
        synchronize: original.port.synchronize.bind(original.port), close: original.port.close.bind(original.port) } });
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    const pending = actor.execute(env.session, env.binding_id, input);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Reserve missed sync."); })]);
      expect(await actor.execute(env.session, env.binding_id, input)).toMatchObject({ status: Status.Rejected, code: Code.ExecutorBusy });
      env.vision.disconnect(); Reflect.set(env.session, "connectedBinding", () => env.window.commit.payload.binding);
      released.release(); expect((await pending).status).toBe(Status.Blocked);
      expect(submitted).toBe(0); expectReserved(env, input.request.request_id); expectReplay(env);
    } finally { released.release(); await pending; env.session.release(env.binding_id); }
  });

  it("Reserve同步故障保持旧实体、历史和持久边界", async () => {
    const env = await setup(), stage = segmentReservationDraft(env), before = visionObservationViews(env), status = env.writer.status();
    try {
      env.files.syncFault = syncFault;
      expect((await env.writer.reserveTitrationSegment(env.session, env.binding_id, stage.write)).status).toBe(WriteStatus.StorageFault);
      expect(visionObservationViews(env)).toEqual(before); expect(env.writer.readTitrationSegment(stage.input.request.request_id)).toBeNull();
      expect(env.writer.status()).toMatchObject({ durable_offset: status.durable_offset, last_durable_boundary: status.last_durable_boundary,
        storage_epoch: status.storage_epoch + 1 });
      const replay = replayVisionObservation(env, env.files.bytes.subarray(0, status.durable_offset));
      expect(replay.readTask(before.task.entity_id)).toEqual(before.task); expect(replay.readTitrationSegment(stage.input.request.request_id)).toBeNull();
    } finally { env.session.release(env.binding_id); }
  });

  it("发送意图sync期间断连，NativePort最终授权拒绝且零运动发送，保留占用", async () => {
    const env = await titrationSegmentRuntime(false), input = env.request(), evidence: DeviceEvidence[] = [];
    const stage = segmentReservationDraft(env, input);
    const unsubscribe = env.port.observe(value => { if (value.operation_id === input.execution_identity.operation_id) evidence.push(value); });
    try {
      env.files.beforeSync = async () => {
        if (lastRecord(env).event_type === JournalEventType.SendIntent) env.vision.disconnect();
      };
      const actor = new TitrationSegmentExecutor(env.options), result = await actor.execute(env.session, env.binding_id, input);
      expect(result).toMatchObject({ status: Status.Blocked, code: Code.DeviceNotRegistered });
      expect(evidence.filter(value => value.observation.kind === ObservationKind.Transport && value.observation.phase === TransportPhase.WriteStarted)).toHaveLength(0);
      expect(env.policy.authorization().mode).toBe(SendAuthorizationMode.RestrictedStop); expectReserved(env, input.request.request_id);
      const reserve = env.writer.readTitrationSegment(input.request.request_id)!.reserve;
      const denied = await env.writer.settleNotSentTitrationSegment(env.session, env.binding_id, () => {
        const now_ms = Date.parse(env.current().task.value.updated_at) + 1;
        const transition = stage.reservation.settleNotSent({ ...env.current(), now_ms }, reserve.receipt.event_id, input.settle_commit_id, true);
        return titrationSegmentEffectDraft(transition, { commit_id: input.settle_commit_id, window_commit_id: stage.draft.payload.window_commit_id,
          binding: stage.draft.payload.binding, request: input.request, execution_identity: input.execution_identity, communication_generation: reserve.commit.correlation.communication_generation, now_ms });
      });
      expect(denied.status).toBe(WriteStatus.Rejected);
      expect(env.writer.readTitrationSegment(input.request.request_id)?.settle).toBeNull();
      expect(records(env.files.bytes).filter(record => record.event_type === JournalEventType.ProtocolRegistered
        && (record.correlation as { operation_id?: string }).operation_id === input.execution_identity.operation_id)).toHaveLength(0);
      expect(await actor.execute(env.session, env.binding_id, input)).toMatchObject({ status: Status.Blocked, code: Code.ExecutorBlocked }); expectReplay(env);
    } finally { unsubscribe(); env.session.release(env.binding_id); await env.port.close(); }
  }, 60000);

  it("运动完整完成后视觉断连仍确认实际用量并保持窗口关闭", async () => {
    const env = await titrationSegmentRuntime(false), input = env.request();
    try {
      let disconnected = false;
      env.files.beforeSync = async () => {
        if (!disconnected && records(env.files.bytes).some(record => {
          const payload = record.payload as { operation_id?: string; observation?: { kind?: ObservationKind } };
          return record.event_type === JournalEventType.DeviceObservation && payload.operation_id === input.execution_identity.operation_id
            && payload.observation?.kind === ObservationKind.Terminal;
        })) {
          disconnected = true;
          env.vision.disconnect();
        }
      };
      const actor = new TitrationSegmentExecutor(env.options), result = await actor.execute(env.session, env.binding_id, input);
      expect(result.status).toBe(Status.Succeeded);
      expect(env.writer.readTitrationSegment(input.request.request_id)?.settle).not.toBeNull();
      expect(env.current().task.value.budgets[0]).toMatchObject({ used_steps: "4", reserved_steps: "0" });
      expect(segmentParent(env.current())).toMatchObject({ used_steps: "4", reserved_steps: "0", active_segment: null, dose_epoch: null });
      expect(env.session.connectedBinding(env.binding_id)).toBeNull(); expect(env.writer.allowDeviceSend()).toBe(true); expectReplay(env);
    } finally { env.session.release(env.binding_id); await env.port.close(); }
  }, 60000);

  it("PMOVE 登记后视觉失联，刷盘指定 HALT 并保留未知用量", async () => {
    const env = await titrationSegmentRuntime(false), input = env.request(), haltId = randomUUID();
    const submit = env.port.submit.bind(env.port);
    env.port.submit = descriptor => {
      const ticket = submit(descriptor);
      if (descriptor.operation_id === input.execution_identity.operation_id) void ticket.registered.then(() => env.vision.disconnect());
      return ticket;
    };
    try {
      const ids = [haltId];
      const actor = new TitrationSegmentExecutor({ ...env.options, next_id: () => ids.shift() ?? randomUUID() });
      expect(await actor.execute(env.session, env.binding_id, input)).toEqual({ status: Status.Blocked, code: TitrationSegmentExecutionCode.UnknownDose });
      const current = env.current();
      expect(current.task.value).toMatchObject({ status: TaskStatus.Paused, pause: { locked: true, reason: "device_unknown" },
        budgets: [{ used_steps: "0", reserved_steps: "4" }], inflight_unit: { operation_id: input.execution_identity.operation_id } });
      expect(segmentParent(current)).toMatchObject({ dose_epoch: null, active_segment: { request_id: input.request.request_id } });
      expect(current.device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
      expect(env.writer.readTitrationSegment(input.request.request_id)?.settle).toBeNull();
      const journal = records(env.files.bytes);
      const operation = (id: string) => journal.filter(record => (record.correlation as { operation_id?: string }).operation_id === id);
      const original = operation(input.execution_identity.operation_id), control = operation(haltId);
      const target = (original[2]?.correlation as { pico_request_id: number }).pico_request_id;
      expect(control.map(record => record.event_type)).toEqual([JournalEventType.SendIntent, JournalEventType.ProtocolRegistered, JournalEventType.DeviceObservation]);
      expect(control[0]).toMatchObject({ payload: { target_operation_id: input.execution_identity.operation_id,
        command: { operation: NativeOperation.Halt, params: { target_id: target, state_version: 0 } } } });
      expect(control[2]).toMatchObject({ payload: { observation: { result: { result_code: TerminalCode.Ok, payload: { target_id: target, target_result_code: TerminalCode.Unknown } } } } });
      expect(original[3]).toMatchObject({ payload: { observation: { result: { result_code: TerminalCode.Unknown, payload: { board_delta: null } } } } });
      expectReplay(env);
    } finally { env.session.release(env.binding_id); await env.port.close(); }
  }, 60000);

  it("Settle同步故障保存原事实但保持两实体预留、预算及旧持久边界", async () => {
    const env = await titrationSegmentRuntime(false), input = env.request();
    let status = env.writer.status();
    try {
      env.files.beforeSync = async () => {
        const payload = lastRecord(env).payload as { operation?: string; phase?: string };
        if (payload.operation === SimulationEffectOperation.TitrationSegment && payload.phase === EffectCommitPhase.Settle) {
          status = env.writer.status(); env.files.syncFault = syncFault;
        }
      };
      const actor = new TitrationSegmentExecutor(env.options);
      expect(await actor.execute(env.session, env.binding_id, input)).toMatchObject({ status: Status.Blocked, code: Code.SettleNotDurable });
      const saved = expectReserved(env, input.request.request_id);
      expect(env.writer.status()).toMatchObject({ durable_offset: status.durable_offset, last_durable_boundary: status.last_durable_boundary });
      const replay = replayVisionObservation(env, env.files.bytes.subarray(0, status.durable_offset));
      expect(replay.readTitrationSegment(input.request.request_id)).toEqual(saved); expect(replay.readTask(input.request.task_id)).toEqual(env.current().task);
      expect(await new TitrationSegmentExecutor(env.options).execute(env.session, env.binding_id, input)).toMatchObject({ status: Status.Blocked });
    } finally { env.session.release(env.binding_id); await env.port.close(); }
  }, 60000);

  it("合法Schema和重算hash的请求量、窗口、预算和事实关联篡改均在重放拒绝", () => {
    const env = runtimes[0]!, lines = env.files.bytes.toString("utf8").trimEnd().split("\n");
    const expanded = records(env.files.bytes);
    let phases = 0;
    for (let index = 0; index < lines.length; index++) {
      const checked = createValidator(SimulationTitrationSegmentRecordSchema)(expanded[index]);
      if (!checked.valid) continue;
      phases++;
      const template = checked.value, prefix = Buffer.from(`${lines.slice(0, index).join("\n")}\n`);
      const edits: ((record: typeof template) => void)[] = [
        record => { Reflect.set(record.payload.request, "volume_ml", 0.0002); },
        record => { Reflect.set(record.payload, "window_commit_id", randomUUID()); },
        record => { Reflect.set(record.payload.changes[0].replacement.value.budgets[0]!, "reserved_steps", "3"); },
        record => { Reflect.set(record.payload, "input_event_ids", [randomUUID()]); },
        record => { Reflect.set(record.correlation, "request_id", randomUUID()); },
      ];
      for (const edit of edits) {
        const record = structuredClone(template); edit(record); const line = rehashVisionWindowRecord(record);
        expect(createValidator(SimulationTitrationSegmentRecordSchema)(record).valid).toBe(true);
        const replay = replayVisionObservation(env, prefix), before = replay.status().last_verified_boundary;
        expect(() => replay.consumeLine(line, env.segment)).toThrow();
        expect(replay.status()).toMatchObject({ status: JournalReplayStatus.Rejected, last_verified_boundary: before });
      }
    }
    expect(phases).toBe(2);
  });

  it("正式恢复保留在途预算与历史，物理失效后拒绝旧Settle且不自动重发", async () => {
    const env = runtimes[0]!, lines = env.files.bytes.toString("utf8").trimEnd().split("\n");
    const expanded = records(env.files.bytes);
    const settleIndex = expanded.findIndex(record => {
      const checked = createValidator(SimulationTitrationSegmentRecordSchema)(record);
      return checked.valid && checked.value.payload.phase === EffectCommitPhase.Settle;
    });
    expect(settleIndex).toBeGreaterThan(0);
    const source = replayVisionObservation(env, Buffer.from(`${lines.slice(0, settleIndex).join("\n")}\n`), 2);
    const settle = createValidator(SimulationTitrationSegmentRecordSchema)(expanded[settleIndex]);
    if (!settle.valid) throw new Error("Original settle record required.");
    const request_id = settle.value.payload.request.request_id, saved = env.writer.readTitrationSegment(request_id)!;
    if (!saved.settle) throw new Error("Original successful settle required.");
    const files = new MemoryJournalFiles(), segment = randomUUID(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec,
      initial_offset: 0, storage_epoch: 2, last_durable_boundary: source.status().last_verified_boundary,
      service_instance_id: randomUUID(), segment_id: segment, enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
    expect((await writer.commit(saved.settle.commit)).status).toBe(WriteStatus.Rejected);
    expect((await writer.commitRecovery({ commit_id: randomUUID(), recovery_event_id: randomUUID(), operation_id: randomUUID(), now_ms: Date.now() + 10000 })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(saved.reserve.commit.payload.request.task_id)!, device = writer.readDevice(env.current().device.entity_id)!;
    expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: [{ used_steps: "0", reserved_steps: "4" }],
      progress: { dose_epoch: null, reserved_steps: "4", active_segment: { request_id } } });
    expect(task.value.inflight_unit).not.toBeNull(); expect(device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
    const bytes = Buffer.from(files.bytes);
    expect((await writer.commit(saved.settle.commit)).status).toBe(WriteStatus.Rejected);
    expect((await writer.reserveTitrationSegment(env.session, env.binding_id, segmentWriteInput({ request: saved.reserve.commit.payload.request,
      execution_identity: { unit_id: saved.reserve.commit.correlation.unit_id, operation_id: saved.reserve.commit.correlation.operation_id },
      reserve_commit_id: randomUUID(), settle_commit_id: randomUUID() }, Date.now() + 10000))).status).toBe(WriteStatus.Rejected);
    expect(files.bytes).toEqual(bytes); expect(writer.readTitrationSegment(request_id)?.reserve).toEqual(source.readTitrationSegment(request_id)?.reserve);
    const replay = replayVisionObservation(env, Buffer.from(`${lines.slice(0, settleIndex).join("\n")}\n`), 2);
    for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readTask(task.entity_id)).toEqual(task); expect(replay.readDevice(device.entity_id)).toEqual(device);
  });

  it("段尾合并写入在同一 sync 内落盘观测、结算与下一窗口，且重放等价", async () => {
    const env = await titrationSegmentRuntime(false, "1150");
    try {
      const driver = new TitrationDoseDriver({ ...env.options, store: env.writer, next_id: randomUUID });
      const first = env.request(0.0001).request;
      const beforeCalls = env.files.calls.length;
      const result = await driver.execute(env, first);
      if (result.status !== TitrationDoseStatus.Segment) throw new Error(JSON.stringify(result));
      const addedCalls = env.files.calls.slice(beforeCalls);
      // reserve (append+sync), send_intent (append+sync), protocol_registered (append+sync), batch [observation, settle, next_window] (append+sync)
      expect(addedCalls).toEqual(["append", "sync", "append", "sync", "append", "sync", "append", "sync"]);
      expect(result.window.commit.payload.dose_epoch).not.toBe(first.dose_epoch);
      expectReplay(env);
    } finally { env.session.release(env.binding_id); await env.port.close(); }
  }, 60000);
});
