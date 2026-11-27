import { journalRecords } from "../fixtures/journal-records.js";
import { archiveRecord } from "../../src/infrastructure/persistence/retention-archive.js";
import { afterAll, describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { TitrationBudgetRevisionRecordSchema } from "../../../contracts/src/titration-budget-revision.js";
import { prepareTitrationBudgetRevision } from "../../src/application/tasks/titration/titration-budget-revision.js";
import { nominalVolumeNl, volumeMlToNl } from "../../src/domain/numeric.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { WriteOutcome, WriteRejectionCode, WriteStatus } from "../../../contracts/src/journal.js";
import type { CommitResult } from "../../../contracts/src/journal.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationTitrationSegmentRecordSchema } from "../../../contracts/src/simulation-commit.js";
import { PauseReason, TaskAllowedOperation, TaskRequirementKind, TaskStatus } from "../../../contracts/src/task-state.js";
import { FinalReviewOutcome, TitrationCompletionRecordSchema, TitrationFinalReviewResolutionRecordSchema } from "../../../contracts/src/titration-lifecycle-commit.js";
import type { SavedFinalReviewResolution } from "../../../contracts/src/titration-lifecycle-commit.js";
import { prepareTitrationResidue } from "../../src/application/tasks/titration/prepare-titration-residue.js";
import { prepareTitrationEndpointLiftAdvance } from "../../src/application/tasks/titration/titration-endpoint-lift.js";
import { TitrationEndpointLiftExecutor } from "../../src/application/tasks/titration/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/index.js";
import { TitrationConclusion } from "../../../contracts/src/titration-progress.js";
import type { SavedTitrationSegment } from "../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { VisionReadyObservationRecordSchema } from "../../../contracts/src/vision-ready-observation.js";
import { NextVisionWindowDraftSchema, NextVisionWindowRecordSchema, ResumeVisionWindowRecordSchema, VisionContextOperation, VisionWindowRecordSchema } from "../../../contracts/src/vision-window-commit.js";
import { TitrationDoseDriver, TitrationDoseStatus } from "../../src/application/tasks/titration/titration-dose-driver.js";
import type { NextVisionWindowDraft, VisionWindowIdentity } from "../../../contracts/src/vision-window-commit.js";
import { prepareNextVisionWindowCommit } from "../../src/application/tasks/core/prepare-next-vision-window.js";
import { prepareTitrationFinalReview } from "../../src/application/tasks/titration/prepare-titration-final-review.js";
import { prepareFinalReviewResolution } from "../../src/application/tasks/core/resolve-titration-final-review.js";
import { TitrationSegmentErrorCode } from "../../src/application/tasks/titration/titration-segment-context.js";
import { TitrationSegmentExecutionStatus as Status } from "../../src/application/tasks/titration/titration-segment-execution.js";
import type { TitrationSegmentExecutionRequest } from "../../src/application/tasks/titration/titration-segment-execution.js";
import { TitrationSegmentExecutor } from "../../src/application/tasks/titration/titration-segment-executor.js";
import { TitrationVisionSession } from "../../src/application/tasks/titration/titration-vision-session.js";
import { snapshotBusinessCommit, validateSimulationFact } from "../../src/infrastructure/persistence/business-commit-state.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { JournalReplayStatus, SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { addDriverHeartbeat } from "../fixtures/add-driver-heartbeat.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { segmentParent } from "../fixtures/titration-segment.js";
import { restoreSegmentWindow, segmentReservationDraft, segmentWriteInput, titrationSegmentRuntime } from "../fixtures/titration-segment-runtime.js";
import { createVisionObservationSession, replayVisionObservation, visionObservationGate, visionObservationViews } from "../fixtures/vision-ready-observation.js";
import type { VisionObservationJournal } from "../fixtures/vision-ready-observation.js";
import { rehashVisionWindowRecord, visionWindowBlockingFact } from "../fixtures/vision-window.js";

type Runtime = Awaited<ReturnType<typeof titrationSegmentRuntime>>;
type Chain = Readonly<{ first_input: TitrationSegmentExecutionRequest; first_bytes: Buffer; first_segment: SavedTitrationSegment;
  next_bytes: Buffer; next_draft: NextVisionWindowDraft; identity: VisionWindowIdentity }>;
const runtimes: Runtime[] = [], chains: Chain[] = [];
let nextId = 90000;
function id(): string { return fixtureId(nextId++); }
function identity(env: VisionObservationJournal): VisionWindowIdentity {
  return { commit_id: id(), operation_id: id(), dose_epoch: id(), now_ms: Math.max(Date.now(), Date.parse(env.current().task.value.updated_at)) };
}
function writerFromReplay(env: Runtime, replay: SimulationJournalReplay) {
  const files = new MemoryJournalFiles(), boundary = replay.status().last_verified_boundary;
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec, initial_offset: 0, last_durable_boundary: boundary,
    storage_epoch: 1, service_instance_id: id(), segment_id: id(), enable_simulation_commits: true, recovery_source: replay.finalizeForRecovery() });
  return { writer, files };
}

type Retry = (writer: AuthoritativeJournalStore, changed: boolean) => Promise<CommitResult>;
async function verifyRequestRetry(env: Runtime, original: CommitResult, commit_id: string, retry: Retry) {
  if (original.status !== WriteStatus.Durable) throw new Error("Durable original request required.");
  const expected = { status: WriteStatus.AlreadyCommitted, commit_id, receipt: original.receipt }, before = Buffer.from(env.files.bytes);
  const recovered = writerFromReplay(env, replayVisionObservation(env));
  for (const writer of [env.writer, recovered.writer]) {
    expect(await retry(writer, false)).toEqual(expected);
    expect(await retry(writer, true)).toMatchObject({ status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict });
  }
  expect(env.files.bytes).toEqual(before); expect(recovered.files.bytes.length).toBe(0);
}

async function verifyCheckpointRequestRetry(env: Runtime, original: CommitResult, commit_id: string, retry: Retry) {
  if (original.status !== WriteStatus.Durable) throw new Error("Durable original request required.");
  const replay = replayVisionObservation(env), boundary = replay.status().last_verified_boundary!;
  const state = SimulationJournalReplay.takeRecoveryState(replay.finalizeForRecovery(), 1, boundary, id()).business.checkpoint([]);
  const prior = state.commits.find(([key]) => key === commit_id)![1];
  expect(typeof prior.request_hash).toBe("string");
  const archive = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => archiveRecord(JSON.parse(line))).filter(row => row !== null);
  for (const withDigest of [true, false]) {
    if (!withDigest) Reflect.deleteProperty(prior, "request_hash");
    const source = new SimulationJournalReplay(1);
    source.restoreRetention({ business: state, boundary, archive, segments: [env.segment] });
    const recovered = writerFromReplay(env, source);
    const result = await retry(recovered.writer, false);
    if (withDigest) expect(result).toEqual({ status: WriteStatus.AlreadyCommitted, commit_id, receipt: original.receipt });
    else expect(result).toMatchObject({ status: WriteStatus.Rejected, code: WriteRejectionCode.IdentityConflict });
    expect(recovered.files.bytes.length).toBe(0);
  }
}

function currentRequest(env: VisionObservationJournal): TitrationSegmentExecutionRequest {
  const { task } = env.current(), parent = segmentParent({ task }), action = task.value.plan.move_list[task.value.action_index];
  const window = env.writer.readLatestVisionWindow(task.entity_id);
  if (!window || action?.action !== ActionType.Titrate) throw new Error("Current titration plan and private window required.");
  return { request: { service_instance_id: window.commit.payload.binding.service_instance_id, request_id: id(), task_id: task.entity_id,
    action_id: task.value.action_ids[task.value.action_index]!, vision_session_id: parent.vision_session_id,
    plan_revision: task.value.plan_revision, dose_epoch: window.commit.payload.dose_epoch, logical_operation_id: id(), volume_ml: 0.0001 },
    execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() };
}
function recordAt(env: VisionObservationJournal, record_seq: number) {
  const lines = env.files.bytes.toString("utf8").trimEnd().split("\n");
  const line = lines[record_seq - 1];
  if (!line) throw new Error("Durable record required.");
  return { record: journalRecords(env.files.bytes)[record_seq - 1] as unknown, prefix: Buffer.from(`${lines.slice(0, record_seq - 1).join("\n")}\n`) };
}
function expectReplay(env: VisionObservationJournal) {
  const status = env.writer.status(), replay = replayVisionObservation(env, env.files.bytes.subarray(0, status.durable_offset));
  const current = visionObservationViews(env);
  expect(replay.readTask(current.task.entity_id)).toEqual(current.task); expect(replay.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) {
    if (!inventory) throw new Error("Inventory required.");
    expect(replay.readInventory(inventory.entity_id)).toEqual(inventory);
  }
  expect(replay.status().last_verified_boundary).toEqual(env.writer.status().last_durable_boundary);
  return replay;
}
async function verifyBudgetRevision(env: Runtime) {
  const before = visionObservationViews(env), { task } = before, parent = segmentParent(before);
  const action = task.value.plan.move_list[task.value.action_index];
  if (action?.action !== ActionType.Titrate || !task.value.pause) throw new Error("Budget pause required.");
  const target = task.value.snapshot.layout.targets.find(entry => entry.tube_id === action.target_tube)!;
  const used = nominalVolumeNl(BigInt(parent.used_steps), task.value.snapshot.calibrations.SYRINGE);
  const added = 100n, denominator = BigInt(used.denominator);
  const remaining = BigInt(parent.budget_nl) - BigInt(used.numerator) / denominator;
  const declared = volumeMlToNl(target.capacity_ml) - remaining - added;
  const input = { task_id: task.entity_id, pause_id: task.value.pause.pause_id, expected_task_version: task.value.task_version,
    expected_plan_revision: task.value.plan_revision, declared_current_volume_ml: Number(declared) / 1e6, additional_budget_ml: Number(added) / 1e6,
    reason: "已核对目标管液量", authorization_source: "现场操作者授权" };
  const revision = { purpose: ClientPurpose.Management as const, session_id: id(), request_id: id(), operation_id: id(), commit_id: id(),
    new_pause_id: id(), now_ms: identity(env).now_ms };
  const prepare = (request = input) => prepareTitrationBudgetRevision(before, request, revision);
  expect(() => prepare({ ...input, declared_current_volume_ml: Number(declared + 1n) / 1e6 })).toThrow();
  expect(() => prepare({ ...input, expected_task_version: input.expected_task_version - 1 })).toThrow();
  const draft = prepare();
  const forged = { ...draft, payload: { ...draft.payload, expected_device_version: before.device.version + 1 } };
  expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
  expect(visionObservationViews(env)).toEqual(before);
  const durable = await env.writer.commit(draft);
  if (durable.status !== WriteStatus.Durable) throw new Error(JSON.stringify(durable));
  expect(await env.writer.commit(draft)).toMatchObject({ ...durable, status: WriteStatus.AlreadyCommitted });
  expect((await env.writer.commit({ ...draft, commit_id: id() })).status).toBe(WriteStatus.Rejected);
  const after = visionObservationViews(env);
  expect(after.task.value).toMatchObject({ status: TaskStatus.Paused, plan: task.value.plan, snapshot: task.value.snapshot,
    plan_revision: task.value.plan_revision + 1, task_version: task.value.task_version + 1, progress_seq: task.value.progress_seq + 1,
    pause: { pause_id: revision.new_pause_id, reason: PauseReason.ManualPause, allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Resume] },
    progress: { stage: TitrationStage.Vision, final_review: null, dose_epoch: null, used_steps: parent.used_steps,
      budget_nl: (BigInt(parent.budget_nl) + added).toString() } });
  expect(after.device).toEqual(before.device);
  expect(after.inventories).toEqual(before.inventories);
  expectReplay(env);
  const saved = recordAt(env, durable.receipt.record_seq);
  const record = createValidator(TitrationBudgetRevisionRecordSchema)(saved.record);
  if (!record.valid) throw new Error("Expected a budget revision record.");
  const altered = { ...record.value, payload: { ...record.value.payload, declared_current_nl: (declared + 1n).toString() } };
  expect(() => replayVisionObservation(env, saved.prefix).consumeLine(rehashVisionWindowRecord(altered), env.segment)).toThrow();
}
async function verifyBudgetResume(env: Runtime) {
  const before = visionObservationViews(env), parent = segmentParent(before), { task } = before;
  const resume = { ...identity(env), purpose: ClientPurpose.Management as const, session_id: id(), request_id: id(),
    input: { task_id: task.entity_id, expected_task_version: task.value.task_version, expected_plan_revision: task.value.plan_revision,
      pause_id: task.value.pause!.pause_id } };
  expect((await env.writer.resumeTitrationWindow(env.session, env.binding_id, resume, () => true)).status).toBe(WriteStatus.Rejected);
  env.session.release(env.binding_id);
  const binding_id = id(), fresh = createVisionObservationSession(env, binding_id);
  try {
    const ready = await fresh.session.prepare(fresh.request);
    expect(ready.binding.plan_revision).toBe(resume.input.expected_plan_revision);
    expect((await env.writer.recordVisionReady(fresh.session, binding_id)).status).toBe(WriteStatus.Durable);
    expect((await env.writer.resumeTitrationWindow(fresh.session, binding_id, { ...resume, input: { ...resume.input, pause_id: id() } }, () => true)).status).toBe(WriteStatus.Rejected);
    const initial = { commit_id: resume.commit_id, operation_id: resume.operation_id, dose_epoch: resume.dose_epoch, now_ms: resume.now_ms };
    expect((await env.writer.openVisionWindow(fresh.session, binding_id, initial)).status).toBe(WriteStatus.Rejected);
    expect(visionObservationViews(env)).toEqual(before);
    expect((await env.writer.resumeTitrationWindow(fresh.session, binding_id, resume, () => false)).status).toBe(WriteStatus.Rejected);
    const opened = await env.writer.resumeTitrationWindow(fresh.session, binding_id, resume, () => true);
    if (opened.status !== WriteStatus.Durable) throw new Error(JSON.stringify(opened));
    expect(await env.writer.resumeTitrationWindow(fresh.session, binding_id, resume, () => true)).toMatchObject({ ...opened, status: WriteStatus.AlreadyCommitted });
    expect(env.current().task.value).toMatchObject({ status: TaskStatus.Running, pause: null, progress: { used_steps: parent.used_steps, dose_epoch: resume.dose_epoch } });
    const saved = recordAt(env, opened.receipt.record_seq);
    const record = createValidator(ResumeVisionWindowRecordSchema)(saved.record);
    if (!record.valid) throw new Error("Expected a resume window record.");
    const altered = { ...record.value, payload: { ...record.value.payload, input: { ...record.value.payload.input, pause_id: id() } } };
    expect(() => replayVisionObservation(env, saved.prefix).consumeLine(rehashVisionWindowRecord(altered), env.segment)).toThrow();
    const now = () => Math.max(env.options.now(), Date.parse(env.current().task.value.updated_at));
    const dose = new TitrationDoseDriver({ ...env.options, store: env.writer, next_id: id, now });
    const refill = await dose.execute({ session: fresh.session, binding_id }, currentRequest(env).request);
    expect(refill, JSON.stringify(refill)).toMatchObject({ status: TitrationDoseStatus.Refill });
    const dispensed = await dose.execute({ session: fresh.session, binding_id }, currentRequest(env).request);
    expect(dispensed, JSON.stringify(dispensed)).toMatchObject({ status: TitrationDoseStatus.FinalReview });
    expect(segmentParent(env.current()).used_steps).toBe((BigInt(parent.used_steps) + 4n).toString());
    expectReplay(env);
  } finally { fresh.session.release(binding_id); }
}
async function verifyEndpointLift(env: Runtime) {
  const before = visionObservationViews(env), parent = segmentParent(before), z = before.device.value.resources.Z.position;
  if (z.knowledge !== StateCertainty.Known) throw new Error("Known target depth required.");
  expect(z.value).not.toBe(0);
  const operation_id = id(), node_id = parent.node_id, now_ms = identity(env).now_ms;
  const atZero = structuredClone(before.device);
  Reflect.set(atZero.value.resources.Z, "position", { ...z, value: 0 });
  const zero = prepareTitrationEndpointLiftAdvance({ task: before.task, device: atZero, now_ms, parent_node_id: node_id }, id(), { operation_id });
  expect(segmentParent({ task: zero.changes[0].replacement }).transfer_progress).toBeNull();
  expect(env.writer.peekDevice(before.device.entity_id)?.value.resources.Z.position).toEqual(z);
  const stale = { ...zero, payload: { ...zero.payload, expected_device_version: before.device.version - 1 } };
  expect((await env.writer.commit(stale)).status).toBe(WriteStatus.Rejected);
  const executor = new TitrationEndpointLiftExecutor({ ...env.options, store: env.writer, now: () => Math.max(Date.now(), Date.parse(env.current().task.value.updated_at)) });
  const result = await executor.execute({ task_id: before.task.entity_id, expected_task_version: before.task.value.task_version,
    identity: { action_id: parent.action_id, action_index: parent.action_index, node_id, vision_session_id: parent.vision_session_id },
    execution_identity: { unit_id: id(), operation_id }, reserve_commit_id: id(), settle_commit_id: id(), correlation: {} });
  expect(result, JSON.stringify(result)).toMatchObject({ status: WaterPositionExecutionStatus.Succeeded });
  const after = visionObservationViews(env);
  expect(segmentParent(after)).toMatchObject({ stage: TitrationStage.PostClean, transfer_progress: null, endpoint: parent.endpoint });
  expect(after.device.value.resources.Z).toMatchObject({ position: { knowledge: StateCertainty.Known, value: 0 },
    stopped: { knowledge: StateCertainty.Known, value: true } });
  expect(after.task.value.budgets).toEqual(before.task.value.budgets);
  expect(after.inventories).toEqual(before.inventories);
  expect(after.device.value.liquid_path).toEqual(before.device.value.liquid_path);
  expectReplay(env);
}
async function verifyResidue(env: Runtime, saved: SavedFinalReviewResolution, empty: boolean) {
  const before = visionObservationViews(env), eventId = saved.receipt.event_id;
  const input = { commit_id: id(), operation_id: id(), pause_id: id(), now_ms: identity(env).now_ms };
  const uncertain = structuredClone(before.device), stopped = uncertain.value.resources.SYRINGE.stopped;
  Reflect.set(uncertain.value.resources.SYRINGE, "stopped", { ...stopped, knowledge: StateCertainty.Unknown,
    value: null, basis: null, candidate: null, unknown_reason: PhysicalUnknownReason.CommunicationLost });
  const locked = prepareTitrationResidue({ task: before.task, device: uncertain }, saved, input);
  expect(locked.changes[0].replacement.value.pause).toMatchObject({ reason: PauseReason.DeviceUnknown, locked: true });
  expect((await env.writer.commit(locked)).status).toBe(WriteStatus.Rejected);
  const checked = await env.writer.checkTitrationResidue(eventId, input);
  await verifyRequestRetry(env, checked, input.commit_id, (writer, changed) =>
    writer.checkTitrationResidue(eventId, { ...input, pause_id: changed ? id() : input.pause_id }));
  const after = visionObservationViews(env), parent = segmentParent(after);
  expect(parent.endpoint).toEqual(segmentParent(before).endpoint);
  expect(parent.stage).toBe(empty ? TitrationStage.PostClean : TitrationStage.Residue);
  expect(after.task.value.status).toBe(empty ? TaskStatus.Running : TaskStatus.Paused);
  if (empty) expect(after.task.value.pause).toBeNull();
  else expect(after.task.value.pause).toMatchObject({ reason: PauseReason.ResidueRemaining, locked: false, pause_id: input.pause_id });
  expect(after.task.value.budgets).toEqual(before.task.value.budgets);
  expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
  expectReplay(env);
  if (empty) {
    const completion = { commit_id: id(), operation_id: id(), now_ms: input.now_ms };
    expect((await env.writer.completeTitration(eventId, completion)).status).toBe(WriteStatus.Rejected);
    await verifyEndpointLift(env);
    const lifted = visionObservationViews(env), prefix = Buffer.from(env.files.bytes);
    const final = { ...completion, now_ms: identity(env).now_ms };
    const result = await env.writer.completeTitration(eventId, final);
    await verifyRequestRetry(env, result, final.commit_id, (writer, changed) =>
      writer.completeTitration(changed ? id() : eventId, final));
    expect(result, JSON.stringify(result)).toMatchObject({ status: WriteStatus.Durable, receipt: { event_id: completion.commit_id } });
    const complete = visionObservationViews(env);
    expect(complete.task.value).toMatchObject({ status: TaskStatus.Succeeded, budgets: lifted.task.value.budgets,
      progress: { stage: TitrationStage.Done, completed: true, endpoint: parent.endpoint } });
    expect(complete.device.value.liquid_path.last_completed_action).toEqual({ action: ActionType.Titrate, action_id: parent.action_id, event_id: completion.commit_id });
    expect(complete.device.value.resources).toEqual(lifted.device.value.resources);
    expect(complete.inventories).toEqual(lifted.inventories);
    expectReplay(env);
    const checked = createValidator(TitrationCompletionRecordSchema)(journalRecords(env.files.bytes).at(-1));
    if (!checked.valid) throw new Error("Expected closed titration completion result.");
    expect(checked.value.payload.action_result.progress).toEqual(complete.task.value.progress);
    const altered = structuredClone(checked.value);
    Reflect.set(altered.payload, "lift_event_id", id());
    expect(() => replayVisionObservation(env, prefix).consumeLine(rehashVisionWindowRecord(altered), env.segment)).toThrow();
  }
}
async function settledPrefix() {
  const source = runtimes[0]!, seed = source.seed, bytes = chains[0]!.first_bytes, files = new MemoryJournalFiles();
  let original: Readonly<{ event_id: string; recorded_at: string }> | null = null;
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: source.codec, initial_offset: 0, last_durable_boundary: null,
    storage_epoch: 1, service_instance_id: seed.service_instance_id, segment_id: seed.segment, enable_simulation_commits: true,
    event_id: () => original?.event_id ?? id(), recorded_at: () => original?.recorded_at ?? new Date().toISOString() });
  const env: VisionObservationJournal = { files, writer, codec: source.codec, segment: seed.segment, service_instance_id: seed.service_instance_id,
    inventory_ids: seed.inventory_ids, current() {
      const task = writer.readTask(seed.task_id), device = writer.readDevice(seed.device_id);
      if (!task || !device) throw new Error("Restored segment entities required.");
      return { task, device };
    } };
  let active: ReturnType<typeof createVisionObservationSession> | undefined;
  let previous = { record_seq: 0, record_hash: GENESIS_HASH };
  try {
    for (const line of bytes.toString("utf8").trimEnd().split("\n")) {
      const record = env.codec.expand(env.codec.verifyLine(Buffer.from(`${line}\n`), previous), writer);
      previous = record; original = record;
      const ready = createValidator(VisionReadyObservationRecordSchema)(record), window = createValidator(VisionWindowRecordSchema)(record);
      const segment = createValidator(SimulationTitrationSegmentRecordSchema)(record);
      let result: CommitResult;
      if (ready.valid) {
        active = createVisionObservationSession(env, ready.value.payload.ready.binding.binding_id);
        expect(await active.session.prepare(active.request)).toEqual(ready.value.payload.ready);
        result = await writer.recordVisionReady(active.session, active.request.binding_id);
      } else if (window.valid) {
        if (!active || window.value.payload.operation !== VisionContextOperation.OpenWindow) throw new Error("Original initial window required.");
        const { commit_id, dose_epoch, now_ms } = window.value.payload;
        result = await writer.openVisionWindow(active.session, active.request.binding_id,
          { commit_id, dose_epoch, now_ms, operation_id: window.value.correlation.operation_id });
      } else if (segment.valid && segment.value.payload.phase === EffectCommitPhase.Reserve) {
        if (!active) throw new Error("Original loaded session required.");
        const { payload, correlation } = segment.value;
        result = await writer.reserveTitrationSegment(active.session, active.request.binding_id, { request: payload.request,
          execution_identity: { unit_id: correlation.unit_id, operation_id: correlation.operation_id }, commit_id: payload.commit_id, now_ms: payload.now_ms });
      } else {
        const fact = validateSimulationFact({ event_type: record.event_type, correlation: record.correlation, payload: record.payload });
        const fields: Record<string, unknown> = { ...record.payload };
        const { commit_id, input_event_ids, settlement_keys, changes, ...payload } = fields;
        result = fact.valid ? await writer.recordFact(fact.value) : await writer.commit(snapshotBusinessCommit({
          event_type: record.event_type, correlation: record.correlation, commit_id, input_event_ids, settlement_keys, changes, payload,
        }, true).draft);
      }
      if (result.status !== WriteStatus.Durable) throw new Error(`Cannot restore genuine settled prefix: ${result.status}`);
    }
    original = null;
    if (!active || !files.bytes.equals(bytes)) throw new Error("Settled prefix must preserve every original record.");
    const saved = writer.readTitrationSegment(chains[0]!.first_input.request.request_id);
    if (!saved?.settle) throw new Error("Original complete segment required.");
    return { ...env, session: active.session, vision: active.vision, binding_id: active.request.binding_id, saved };
  } catch (error) { if (active) active.session.release(active.request.binding_id); throw error; }
}

describe("后续机械就绪窗口与连续加液段", () => {
  afterAll(async () => { for (const env of runtimes) { env.session.release(env.binding_id); await env.port.close(); } });

  it.each([false, true])("同一真实加载连接连续执行两段100nl，累计8步并全链重放（完整取液=%s）", async completed => {
    const env = await titrationSegmentRuntime(completed); runtimes.push(env);
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const before = visionObservationViews(env), initialParent = segmentParent(before);
    const actor = new TitrationSegmentExecutor(env.options), first = currentRequest(env);
    const firstResult = await actor.execute(env.session, env.binding_id, first);
    expect(firstResult.status).toBe(Status.Succeeded);
    const settled = visionObservationViews(env), saved = env.writer.readTitrationSegment(first.request.request_id);
    if (!saved?.settle) throw new Error("Complete first Worker segment required.");
    expect(settled.task.value.budgets[0]).toMatchObject({ used_steps: "4", reserved_steps: "0" });
    expect(segmentParent(settled)).toMatchObject({ used_steps: "4", dose_epoch: null, active_segment: null });
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const first_bytes = Buffer.from(env.files.bytes), nextIdentity = identity(env), candidate = prepareNextVisionWindowCommit(env.current(), saved, nextIdentity);
    const calls = env.files.calls.length, opened = await env.writer.openNextVisionWindow(env.session, env.binding_id, first.request.request_id, nextIdentity);
    if (opened.status !== WriteStatus.Durable) throw new Error("Durable subsequent window required.");
    expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]);
    expect(env.writer.readVisionWindow(nextIdentity.commit_id)).toEqual({ commit: candidate, receipt: opened.receipt });
    expect(candidate.payload).toMatchObject({ operation: VisionContextOperation.NextWindow, action_result: null,
      segment_request_id: first.request.request_id, settlement_event_id: saved.settle.receipt.event_id, dose_epoch: nextIdentity.dose_epoch,
      binding: { ...env.window.commit.payload.binding, task_version: settled.task.value.task_version,
        device_version: settled.device.version, progress_seq: settled.task.value.progress_seq } });
    expect(candidate.input_event_ids).toEqual([saved.settle.receipt.event_id]);
    expect(candidate.settlement_keys).toEqual([`vision/settlement/${saved.settle.receipt.event_id}/open_window`]);
    expect(candidate.payload.dose_epoch).not.toBe(env.window.commit.payload.dose_epoch);
    expect(visionObservationViews(env)).toEqual({ ...settled, task: candidate.changes[0].replacement });
    const next_bytes = Buffer.from(env.files.bytes), closedCalls = env.files.calls.length;
    chains[Number(completed)] = { first_input: first, first_bytes, first_segment: saved, next_bytes, next_draft: candidate, identity: nextIdentity };
    expect(await env.writer.openNextVisionWindow(env.session, env.binding_id, first.request.request_id, nextIdentity)).toEqual({
      status: WriteStatus.AlreadyCommitted, commit_id: nextIdentity.commit_id, receipt: opened.receipt });
    for (const changed of [{ ...nextIdentity, operation_id: id() }, { ...nextIdentity, dose_epoch: id() },
      { ...nextIdentity, now_ms: nextIdentity.now_ms + 1 }, { ...nextIdentity, commit_id: id() }])
      expect((await env.writer.openNextVisionWindow(env.session, env.binding_id, first.request.request_id, changed)).status).toBe(WriteStatus.Rejected);
    expect((await env.writer.openVisionWindow(env.session, env.binding_id, nextIdentity)).status).toBe(WriteStatus.Rejected);
    expect(await actor.execute(env.session, env.binding_id, first)).toEqual(firstResult);
    const second = currentRequest(env), stale = { ...second, request: { ...second.request, dose_epoch: first.request.dose_epoch } };
    expect((await actor.execute(env.session, env.binding_id, stale)).status).toBe(Status.Rejected);
    expect(env.files.bytes).toEqual(next_bytes); expect(env.files.calls).toHaveLength(closedCalls);
    const secondResult = await actor.execute(env.session, env.binding_id, second);
    expect(secondResult, JSON.stringify(secondResult)).toMatchObject({ status: Status.Succeeded });
    const current = visionObservationViews(env), parent = segmentParent(current), secondSaved = env.writer.readTitrationSegment(second.request.request_id);
    expect(current.task.value.budgets[0]).toMatchObject({ budget_nl: initialParent.budget_nl, used_steps: "8", reserved_steps: "0" });
    expect(parent).toMatchObject({ stage: TitrationStage.Vision, used_steps: "8", reserved_steps: "0", dose_epoch: null,
      active_segment: null, pending_unit_id: null, transfer_progress: { stage: TransferStage.Done } });
    expect(parent.dependency_versions.sources).toHaveLength(completed ? 1 : 0);
    expect(current.task.value.inflight_unit).toBeNull(); expect(current.inventories).toEqual(before.inventories);
    const position = before.device.value.resources.SYRINGE.position;
    if (position.knowledge !== StateCertainty.Known) throw new Error("Original known syringe position required.");
    expect(current.device.value.resources.SYRINGE.position).toMatchObject({ knowledge: StateCertainty.Known, value: position.value - 8 });
    const originalContents = before.device.value.liquid_path.syringe_contents, contents = current.device.value.liquid_path.syringe_contents;
    if (originalContents.knowledge !== StateCertainty.Known || contents.knowledge !== StateCertainty.Known) throw new Error("Known syringe contents required.");
    const originalVolume = originalContents.value.volume_nl, remaining = contents.value.volume_nl;
    expect(BigInt(remaining.numerator) * BigInt(originalVolume.denominator)).toBe(
      (BigInt(originalVolume.numerator) - 200n * BigInt(originalVolume.denominator)) * BigInt(remaining.denominator));
    expect(contents.value.source_id).toBe(originalContents.value.source_id); expect(contents.value.batch_id).toBe(originalContents.value.batch_id);
    expect(secondSaved?.reserve.commit.payload.binding).toEqual(candidate.payload.binding);
    expect(secondSaved?.reserve.commit.payload.window_commit_id).toBe(nextIdentity.commit_id);
    expect(env.session.connectedBinding(env.binding_id)).toEqual(env.window.commit.payload.binding);
    const afterBytes = Buffer.from(env.files.bytes), afterCalls = env.files.calls.length;
    expect(await actor.execute(env.session, env.binding_id, first)).toEqual(firstResult);
    expect(await actor.execute(env.session, env.binding_id, second)).toEqual(secondResult);
    expect(await env.writer.openNextVisionWindow(env.session, env.binding_id, first.request.request_id, nextIdentity)).toEqual({
      status: WriteStatus.AlreadyCommitted, commit_id: nextIdentity.commit_id, receipt: opened.receipt });
    expect(segmentParent(env.current()).dose_epoch).toBeNull();
    expect((await env.writer.openNextVisionWindow(env.session, env.binding_id, first.request.request_id, identity(env))).status).toBe(WriteStatus.Rejected);
    expect(env.files.bytes).toEqual(afterBytes); expect(env.files.calls).toHaveLength(afterCalls);
    const replay = expectReplay(env);
    expect(replay.readTitrationSegment(first.request.request_id)).toEqual(saved);
    expect(replay.readTitrationSegment(second.request.request_id)).toEqual(secondSaved);
    expect(replay.readLatestVisionWindow(current.task.entity_id)).toEqual({ commit: candidate, receipt: opened.receipt });
  }, 60000);

  it("纯候选仅推进任务版本、进度与窗口，当前实体或原段不匹配时拒绝", async () => {
    const env = await settledPrefix(), before = visionObservationViews(env), nextIdentity = identity(env);
    try {
      const draft = prepareNextVisionWindowCommit(env.current(), env.saved, nextIdentity), parent = segmentParent(before), replacement = draft.changes[0].replacement;
      expect(createValidator(NextVisionWindowDraftSchema)(draft).valid).toBe(true);
      expect(draft.changes).toHaveLength(1); expect(draft.changes[0].expected_version).toBe(before.task.version);
      expect(replacement).toEqual({ ...before.task, version: before.task.version + 1, value: { ...before.task.value,
        task_version: before.task.value.task_version + 1, progress_seq: before.task.value.progress_seq + 1,
        updated_at: new Date(nextIdentity.now_ms).toISOString(), progress: { ...parent, node_index: parent.node_index + 1, dose_epoch: nextIdentity.dose_epoch } } });
      expect(Object.isFrozen(draft)).toBe(true); expect(Object.isFrozen(draft.payload.binding)).toBe(true);
      expect(Object.isFrozen(replacement.value.budgets)).toBe(true); expect(Object.isFrozen(replacement.value.progress)).toBe(true);
      expect(visionObservationViews(env)).toEqual(before);
      expect(() => prepareNextVisionWindowCommit({ ...env.current(), task: { ...before.task, version: before.task.version + 1 } }, env.saved, nextIdentity)).toThrow();
      expect(() => prepareNextVisionWindowCommit({ ...env.current(), device: { ...before.device, version: before.device.version + 1 } }, env.saved, nextIdentity)).toThrow();
      expect(() => prepareNextVisionWindowCommit(env.current(), { ...env.saved, settle: null }, nextIdentity)).toThrow();
      const stale = structuredClone(env.saved);
      Reflect.set(stale.settle!.commit.changes[0].replacement.value, "plan_revision", before.task.value.plan_revision + 1);
      expect(() => prepareNextVisionWindowCommit(env.current(), stale, nextIdentity)).toThrow();
    } finally { env.session.release(env.binding_id); }
  });

  it("未知段与仅Reserve的未完整段均不能打开后续窗口", async () => {
    const env = await restoreSegmentWindow(runtimes[0]!.seed), input = currentRequest(env), stage = segmentReservationDraft(env, input);
    try {
      let bytes = Buffer.from(env.files.bytes);
      expect((await env.writer.openNextVisionWindow(env.session, env.binding_id, id(), identity(env))).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes);
      expect((await env.writer.reserveTitrationSegment(env.session, env.binding_id, stage.write)).status).toBe(WriteStatus.Durable);
      const before = visionObservationViews(env); bytes = Buffer.from(env.files.bytes);
      const saved = env.writer.readTitrationSegment(input.request.request_id)!;
      expect(saved.settle).toBeNull();
      expect((await env.writer.openNextVisionWindow(env.session, env.binding_id, input.request.request_id, identity(env))).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes); expect(visionObservationViews(env)).toEqual(before);
      expect(env.writer.readTitrationSegment(input.request.request_id)).toEqual(saved); expectReplay(env);
    } finally { env.session.release(env.binding_id); }
  });

  it("合法DTO、公开段副本、伪造会话与失效连接不能代替持久化状态因果链", async () => {
    const env = await settledPrefix(), nextIdentity = identity(env), before = visionObservationViews(env), bytes = Buffer.from(env.files.bytes);
    const draft = prepareNextVisionWindowCommit(env.current(), env.saved, nextIdentity), request_id = chains[0]!.first_input.request.request_id;
    try {
      expect(createValidator(NextVisionWindowDraftSchema)(draft).valid).toBe(true);
      expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected);
      const forged = Object.setPrototypeOf({ connectedBinding: () => env.saved.reserve.commit.payload.binding }, TitrationVisionSession.prototype);
      const idle = createVisionObservationSession(env);
      Reflect.set(idle.session, "connectedBinding", () => env.saved.reserve.commit.payload.binding);
      for (const session of [draft, env.saved, forged, idle.session])
        expect((await env.writer.openNextVisionWindow(session as TitrationVisionSession, env.binding_id, request_id, nextIdentity)).status).toBe(WriteStatus.Rejected);
      const copy = env.writer.readTitrationSegment(request_id)!;
      Reflect.set(copy.settle!.receipt, "event_id", id()); Reflect.set(copy.reserve.commit.payload.binding, "project_hash", "f".repeat(64));
      expect(env.writer.readTitrationSegment(request_id)).toEqual(env.saved);
      env.vision.disconnect(); Reflect.set(env.session, "connectedBinding", () => env.saved.reserve.commit.payload.binding);
      expect((await env.writer.openNextVisionWindow(env.session, env.binding_id, request_id, nextIdentity)).status).toBe(WriteStatus.Rejected);
      env.session.release(env.binding_id);
      expect((await env.writer.openNextVisionWindow(env.session, env.binding_id, request_id, nextIdentity)).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes); expect(visionObservationViews(env)).toEqual(before);
      expect(env.writer.readVisionWindow(nextIdentity.commit_id)).toBeNull(); expectReplay(env);
    } finally { env.session.release(env.binding_id); }
  });

  it("后续窗口排队期间释放或断连，追加前拒绝并保持关闭窗口", async () => {
    for (const disconnect of [false, true]) {
      const env = await settledPrefix(), before = visionObservationViews(env), nextIdentity = identity(env), calls = env.files.calls.length;
      const prior = env.writer.readLatestVisionWindow(before.task.entity_id), entered = visionObservationGate(), released = visionObservationGate();
      env.files.beforeSync = async () => { entered.release(); await released.promise; };
      const blocker = env.writer.recordFact(visionWindowBlockingFact(env, runtimes[0]!.seed));
      let pending: ReturnType<AuthoritativeJournalStore["openNextVisionWindow"]> | undefined;
      try {
        await Promise.race([entered.promise, blocker.then(() => { throw new Error("Queue blocker missed sync."); })]);
        pending = env.writer.openNextVisionWindow(env.session, env.binding_id, chains[0]!.first_input.request.request_id, nextIdentity);
        if (disconnect) env.vision.disconnect(); else env.session.release(env.binding_id);
        released.release(); expect((await blocker).status).toBe(WriteStatus.Durable); expect((await pending).status).toBe(WriteStatus.Rejected);
        expect(env.files.calls.slice(calls)).toEqual(["append", "sync"]); expect(visionObservationViews(env)).toEqual(before);
        expect(env.writer.readVisionWindow(nextIdentity.commit_id)).toBeNull(); expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toEqual(prior);
        expect(env.writer.readTitrationSegment(chains[0]!.first_input.request.request_id)).toEqual(env.saved); expectReplay(env);
      } finally { released.release(); await blocker; if (pending) await pending; env.session.release(env.binding_id); }
    }
  });

  it.each([
    { remaining: "1151", volume_ml: 0.000575, used: "23", code: TitrationSegmentErrorCode.BudgetExceeded },
    { remaining: "1001", volume_ml: 0.0005, used: "20", code: TitrationSegmentErrorCode.RefillRequired },
  ])("真实完整段的预算或余液耗尽时保持关闭（%o）", async scenario => {
    const env = await titrationSegmentRuntime(false, scenario.remaining);
    try {
      const request = env.request(scenario.volume_ml), actor = new TitrationSegmentExecutor(env.options);
      expect((await actor.execute(env.session, env.binding_id, request)).status).toBe(Status.Succeeded);
      const before = visionObservationViews(env), saved = env.writer.readTitrationSegment(request.request.request_id), nextIdentity = identity(env);
      if (!saved?.settle) throw new Error("Real complete boundary segment required.");
      expect(before.task.value.budgets[0]).toMatchObject({ used_steps: scenario.used, reserved_steps: "0" });
      expect(() => prepareNextVisionWindowCommit(env.current(), saved, nextIdentity)).toThrowError(expect.objectContaining({ code: scenario.code }));
      const bytes = Buffer.from(env.files.bytes), calls = env.files.calls.length, prior = env.writer.readLatestVisionWindow(before.task.entity_id);
      expect((await env.writer.openNextVisionWindow(env.session, env.binding_id, request.request.request_id, nextIdentity)).status).toBe(WriteStatus.Rejected);
      expect(env.files.bytes).toEqual(bytes); expect(env.files.calls).toHaveLength(calls); expect(visionObservationViews(env)).toEqual(before);
      expect(segmentParent(env.current()).dose_epoch).toBeNull(); expect(env.writer.readVisionWindow(nextIdentity.commit_id)).toBeNull();
      expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toEqual(prior); expectReplay(env);
      const reviewIdentity = { commit_id: id(), operation_id: id(), final_review_id: id(), now_ms: nextIdentity.now_ms };
      if (scenario.code === TitrationSegmentErrorCode.RefillRequired) {
        expect(() => prepareTitrationFinalReview(env.current(), saved, reviewIdentity)).toThrow();
      } else {
        const draft = prepareTitrationFinalReview(env.current(), saved, reviewIdentity);
        const forged = { ...draft, payload: { ...draft.payload, settlement_event_id: id() } };
        expect((await env.writer.commit(forged)).status).toBe(WriteStatus.Rejected);
        expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Durable);
        expect((await env.writer.commit(draft)).status).toBe(WriteStatus.AlreadyCommitted);
        expect((await env.writer.commit({ ...draft, commit_id: id() })).status).toBe(WriteStatus.Rejected);
        const after = visionObservationViews(env);
        expect(after.task.value).toMatchObject({ budgets: before.task.value.budgets, progress: {
          stage: TitrationStage.FinalReview, dose_epoch: null, used_steps: "23", final_review: {
            final_review_id: reviewIdentity.final_review_id, progress_seq: before.task.value.progress_seq,
            deadline_at: new Date(reviewIdentity.now_ms + before.task.value.snapshot.actions.vision_final_review_timeout_ms).toISOString(), conclusion: null,
          },
        } });
        expect(after.device).toEqual(before.device);
        expect(after.inventories).toEqual(before.inventories);
        expectReplay(env);
      }
    } finally { env.session.release(env.binding_id); await env.port.close(); }
  }, 60000);

  it.each([
    { outcome: FinalReviewOutcome.Completed, remaining: "1151" },
    { outcome: FinalReviewOutcome.Completed, remaining: "1150" },
    { outcome: FinalReviewOutcome.NeedsMore, remaining: "1151" },
    { outcome: FinalReviewOutcome.Timeout, remaining: "1151" },
  ])("真实预算耗尽的最终判断与余液检查（$outcome，初始液量分子 $remaining）", async ({ outcome, remaining }) => {
    const env = await titrationSegmentRuntime(false, remaining);
    const heartbeat = outcome === FinalReviewOutcome.NeedsMore ? addDriverHeartbeat(env) : null;
    try {
      const request = env.request(0.000575);
      expect((await new TitrationSegmentExecutor(env.options).execute(env.session, env.binding_id, request)).status).toBe(Status.Succeeded);
      const settled = env.writer.readTitrationSegment(request.request.request_id)!;
      const start = prepareTitrationFinalReview(env.current(), settled, {
        commit_id: id(), operation_id: id(), final_review_id: id(), now_ms: identity(env).now_ms,
      });
      const started = await env.writer.commit(start);
      if (started.status !== WriteStatus.Durable) throw new Error(JSON.stringify(started));
      const before = visionObservationViews(env), parent = segmentParent(before), review = parent.final_review!;
      const deadline = Date.parse(review.deadline_at), timeout = outcome === FinalReviewOutcome.Timeout;
      const input = { commit_id: id(), operation_id: id(), final_review_id: review.final_review_id, outcome,
        pause_id: outcome === FinalReviewOutcome.Completed ? null : id(), now_ms: timeout ? deadline : deadline - 1 };
      const resolve = () => env.writer.resolveTitrationFinalReview(env.session, env.binding_id, started.receipt.event_id, input);
      const saved = { commit: start, receipt: started.receipt }, draft = prepareFinalReviewResolution(before.task, saved, input);
      expect(() => prepareFinalReviewResolution(before.task, saved, { ...input, now_ms: timeout ? deadline - 1 : deadline })).toThrow();
      if (!timeout) {
        expect((await env.writer.commit(draft)).status).toBe(WriteStatus.Rejected);
        expect((await env.writer.resolveTitrationFinalReview(env.session, id(), started.receipt.event_id, input)).status).toBe(WriteStatus.Rejected);
      } else {
        env.vision.disconnect();
        const late = { ...input, outcome: FinalReviewOutcome.NeedsMore, now_ms: deadline - 1 };
        expect((await env.writer.resolveTitrationFinalReview(env.session, env.binding_id, started.receipt.event_id, late)).status).toBe(WriteStatus.Rejected);
      }
      expect(visionObservationViews(env)).toEqual(before);
      const event = started.receipt.event_id;
      const retry: Retry = (writer, changed) => timeout
        ? writer.timeoutTitrationFinalReview(event, { ...input, now_ms: input.now_ms + Number(changed) })
        : writer.resolveTitrationFinalReview(env.session, env.binding_id, event, { ...input, operation_id: changed ? id() : input.operation_id });
      const result = timeout ? await env.writer.timeoutTitrationFinalReview(event, input) : await resolve();
      await verifyRequestRetry(env, result, input.commit_id, retry);
      if (timeout) await verifyCheckpointRequestRetry(env, result, input.commit_id, retry);
      if (result.status !== WriteStatus.Durable) throw new Error(JSON.stringify(result));
      const after = visionObservationViews(env);
      expect(after.task.value.budgets).toEqual(before.task.value.budgets);
      expect(after.device).toEqual(before.device); expect(after.inventories).toEqual(before.inventories);
      if (outcome === FinalReviewOutcome.Completed) {
        expect(segmentParent(after)).toMatchObject({ stage: TitrationStage.Residue, final_review: { conclusion: TitrationConclusion.Completed },
          endpoint: { conclusion: TitrationConclusion.Completed, event_id: result.receipt.event_id } });
      } else {
        expect(after.task.value).toMatchObject({ status: TaskStatus.Paused, pause: { pause_id: input.pause_id, reason: PauseReason.BudgetExhausted,
          allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.ReviseBudget],
          required_items: [{ kind: TaskRequirementKind.BudgetRevision, action_id: parent.action_id, plan_revision: parent.plan_revision }] } });
        expect(segmentParent(after).final_review?.conclusion).toBe(timeout ? null : TitrationConclusion.NeedsMore);
      }
      expectReplay(env);
      const resolution = recordAt(env, result.receipt.record_seq);
      const record = createValidator(TitrationFinalReviewResolutionRecordSchema)(resolution.record);
      if (!record.valid) throw new Error("Expected a final review resolution record.");
      const altered = structuredClone(record.value);
      Reflect.set(altered.payload, "start_event_id", id());
      expect(() => replayVisionObservation(env, resolution.prefix).consumeLine(rehashVisionWindowRecord(altered), env.segment)).toThrow();
      if (outcome === FinalReviewOutcome.Completed) await verifyResidue(env, { commit: draft, receipt: result.receipt }, remaining === "1150");
      if (heartbeat) {
        await verifyBudgetRevision(env);
        await verifyBudgetResume(env);
      }
    } finally {
      env.session.release(env.binding_id);
      if (heartbeat) await heartbeat.close();
      else await env.port.close();
    }
  }, 60000);

  it("后续窗口sync故障前后均保持原关闭窗口、用量、库存及持久边界", async () => {
    const env = await settledPrefix(), before = visionObservationViews(env), status = env.writer.status(), nextIdentity = identity(env);
    const prior = env.writer.readLatestVisionWindow(before.task.entity_id), request_id = chains[0]!.first_input.request.request_id;
    const entered = visionObservationGate(), released = visionObservationGate();
    env.files.beforeSync = async () => { entered.release(); await released.promise; };
    env.files.syncFault = { operation: "sync", phase: "flush", code: "next_window_sync_fault", platform_code: null,
      message: "Injected subsequent window sync failure.", write_outcome: WriteOutcome.Uncertain };
    const pending = env.writer.openNextVisionWindow(env.session, env.binding_id, request_id, nextIdentity);
    try {
      await Promise.race([entered.promise, pending.then(() => { throw new Error("Subsequent window missed sync."); })]);
      expect(visionObservationViews(env)).toEqual(before); expect(segmentParent(env.current()).dose_epoch).toBeNull();
      expect(env.writer.readVisionWindow(nextIdentity.commit_id)).toBeNull(); expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toEqual(prior);
      expect(env.writer.status().last_durable_boundary).toEqual(status.last_durable_boundary);
      released.release(); const failed = await pending;
      expect(failed).toMatchObject({ status: WriteStatus.StorageFault, phase: "sync", code: "next_window_sync_fault" });
      expect(visionObservationViews(env)).toEqual(before); expect(env.writer.readTitrationSegment(request_id)).toEqual(env.saved);
      expect(env.writer.readVisionWindow(nextIdentity.commit_id)).toBeNull(); expect(env.writer.readLatestVisionWindow(before.task.entity_id)).toEqual(prior);
      expect(env.writer.status()).toMatchObject({ durable_offset: status.durable_offset, last_durable_boundary: status.last_durable_boundary,
        storage_epoch: status.storage_epoch + 1 });
      const bytes = Buffer.from(env.files.bytes), calls = env.files.calls.length;
      expect(await env.writer.openNextVisionWindow(env.session, env.binding_id, request_id, nextIdentity)).toEqual(failed);
      expect(env.files.bytes).toEqual(bytes); expect(env.files.calls).toHaveLength(calls);
      const replay = replayVisionObservation(env, env.files.bytes.subarray(0, status.durable_offset));
      expect(replay.readTask(before.task.entity_id)).toEqual(before.task); expect(replay.readDevice(before.device.entity_id)).toEqual(before.device);
      expect(replay.readLatestVisionWindow(before.task.entity_id)).toEqual(prior); expect(replay.readTitrationSegment(request_id)).toEqual(env.saved);
    } finally { released.release(); await pending; env.session.release(env.binding_id); }
  });

  it("严格结构、原hash及合法Schema重算hash的段关联、版本、预算和重复nonce篡改均拒绝", () => {
    const env = runtimes[0]!, chain = chains[0]!;
    const checked = createValidator(NextVisionWindowRecordSchema)(journalRecords(chain.next_bytes).at(-1));
    if (!checked.valid) throw new Error("Original strict subsequent window record required.");
    const template = checked.value, boundary = replayVisionObservation(env, chain.first_bytes).status().last_verified_boundary;
    const extra = structuredClone(template); Reflect.set(extra.payload, "ready_event_id", id());
    expect(createValidator(NextVisionWindowRecordSchema)(extra).valid).toBe(false);
    const missing = structuredClone(template); Reflect.deleteProperty(missing.payload, "settlement_event_id");
    expect(createValidator(NextVisionWindowRecordSchema)(missing).valid).toBe(false);
    const badHash = structuredClone(template); Reflect.set(badHash.payload.binding, "project_hash", "f".repeat(64));
    const structuralLines = [rehashVisionWindowRecord(extra), rehashVisionWindowRecord(missing), Buffer.from(`${JSON.stringify(badHash)}\n`)];
    for (const invalid of structuralLines) {
      const replay = replayVisionObservation(env, chain.first_bytes);
      expect(() => replay.consumeLine(invalid, env.segment)).toThrow();
      expect(replay.status()).toMatchObject({ status: JournalReplayStatus.Rejected, last_verified_boundary: boundary });
    }
    const edits: ((record: typeof template) => void)[] = [
      record => { Reflect.set(record.payload, "segment_request_id", id()); },
      record => { Reflect.set(record.payload, "settlement_event_id", id()); },
      record => { Reflect.set(record.payload, "input_event_ids", [id()]); },
      record => { Reflect.set(record.payload, "settlement_keys", [`vision/settlement/${id()}/open_window`]); },
      record => { Reflect.set(record.payload.binding, "task_version", record.payload.binding.task_version + 1); },
      record => { Reflect.set(record.payload.binding, "connection_id", id()); },
      record => { Reflect.set(record.payload.changes[0].replacement.value.budgets[0]!, "used_steps", "5"); },
      record => { Reflect.set(record.payload, "dose_epoch", env.window.commit.payload.dose_epoch); },
    ];
    for (const edit of edits) {
      const record = structuredClone(template); edit(record); const altered = rehashVisionWindowRecord(record);
      expect(createValidator(NextVisionWindowRecordSchema)(record).valid).toBe(true);
      const replay = replayVisionObservation(env, chain.first_bytes), task = replay.readTask(template.correlation.task_id);
      expect(() => replay.consumeLine(altered, env.segment)).toThrow();
      expect(replay.status()).toMatchObject({ status: JournalReplayStatus.Rejected, last_verified_boundary: boundary });
      expect(replay.readVisionWindow(chain.identity.commit_id)).toBeNull(); expect(replay.readTask(template.correlation.task_id)).toEqual(task);
      expect(replay.readTitrationSegment(chain.first_input.request.request_id)).toEqual(chain.first_segment);
    }
  });

  it("正式恢复关闭后续dose_epoch并保留首段用量与窗口历史，新服务拒绝旧会话续开", async () => {
    const env = runtimes[0]!, chain = chains[0]!, source = replayVisionObservation(env, chain.next_bytes, 2);
    const before = source.readTask(env.current().task.entity_id)!, oldDevice = source.readDevice(env.current().device.entity_id)!;
    const saved = source.readVisionWindow(chain.identity.commit_id), first = source.readTitrationSegment(chain.first_input.request.request_id);
    const files = new MemoryJournalFiles(), segment = id(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: env.codec,
      initial_offset: 0, storage_epoch: 2, last_durable_boundary: source.status().last_verified_boundary,
      service_instance_id: id(), segment_id: segment, enable_simulation_commits: true, recovery_source: source.finalizeForRecovery() });
    expect(segmentParent({ task: before }).dose_epoch).toBe(chain.identity.dose_epoch);
    expect((await writer.openNextVisionWindow(env.session, env.binding_id, chain.first_input.request.request_id, chain.identity)).status).toBe(WriteStatus.Rejected);
    expect((await writer.commit(chain.next_draft)).status).toBe(WriteStatus.Rejected); expect(files.bytes.length).toBe(0);
    expect((await writer.commitRecovery({ commit_id: id(), recovery_event_id: id(), operation_id: id(),
      now_ms: Math.max(Date.now(), Date.parse(before.value.updated_at)) + 10000 })).status).toBe(WriteStatus.Durable);
    const task = writer.readTask(before.entity_id)!, device = writer.readDevice(oldDevice.entity_id)!, bytes = Buffer.from(files.bytes);
    expect(task.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: before.value.budgets,
      progress: { ...before.value.progress, dose_epoch: null }, inflight_unit: null });
    expect(task.value.budgets[0]).toMatchObject({ used_steps: "4", reserved_steps: "0" });
    expect(writer.readVisionWindow(env.window.commit.commit_id)).toEqual(source.readVisionWindow(env.window.commit.commit_id));
    expect(writer.readLatestVisionWindow(before.entity_id)).toEqual(saved); expect(writer.readTitrationSegment(chain.first_input.request.request_id)).toEqual(first);
    expect(() => prepareNextVisionWindowCommit({ task, device }, chain.first_segment, chain.identity)).toThrow();
    expect((await writer.openNextVisionWindow(env.session, env.binding_id, chain.first_input.request.request_id, chain.identity)).status).toBe(WriteStatus.Rejected);
    expect((await writer.reserveTitrationSegment(env.session, env.binding_id, segmentWriteInput(chain.first_input, Date.now() + 10000))).status).toBe(WriteStatus.Rejected);
    expect(files.bytes).toEqual(bytes);
    for (const inventory_id of env.inventory_ids) expect(writer.readInventory(inventory_id)).toEqual(source.readInventory(inventory_id));
    const replay = replayVisionObservation(env, chain.next_bytes, 2);
    for (const line of files.bytes.toString("utf8").trimEnd().split("\n")) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    expect(replay.readTask(before.entity_id)).toEqual(task); expect(replay.readDevice(oldDevice.entity_id)).toEqual(device);
    expect(replay.readLatestVisionWindow(before.entity_id)).toEqual(saved); expect(replay.readTitrationSegment(chain.first_input.request.request_id)).toEqual(first);
  });
});
