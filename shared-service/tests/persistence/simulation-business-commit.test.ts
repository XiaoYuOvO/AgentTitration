import { MotionMode, ReferenceKind } from "../../../contracts/src/device-results.js";
import { UvStage } from "../../../contracts/src/action-progress.js";
import { PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { PhysicalBasis } from "../../../contracts/src/inventory.js";
import { CommunicationState, CounterSource } from "../../../contracts/src/device-results.js";
import { WriteOutcome } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { SimulationOperation, EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { ExecutionUnitKind } from "../../../contracts/src/execution-unit.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteStatus } from "../../../contracts/src/journal.js";
import { TerminalCode, Effect, EvidenceBasis } from "../../../contracts/src/device-results.js";
import { describe, expect, it, vi } from "vitest";
import type { FactDraft } from "../../../contracts/src/journal.js";
import { singleMemberSettlementKey } from "../../../contracts/src/simulation-commit.js";
import type { SimulationEffectDraft, SimulationInitializationDraft } from "../../../contracts/src/simulation-commit.js";
import type { TaskBusinessDraft } from "../../../contracts/src/task-commit.js";
import { UvAction } from "../../src/application/actions/uv/index.js";
import { BusinessCommitState } from "../../src/infrastructure/persistence/business-commit-state.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { recoveryCommitFixture } from "../fixtures/recovery-commit.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";

const instance = fixtureId(801), generation = fixtureId(304);
const execution = { unit_id: fixtureId(301), operation_id: fixtureId(302), pause_id: fixtureId(303) };
function scenario() {
  const base = createActionContext(), declaration = fixtureId(205);
  const known = <T>(value: T) => ({ knowledge: StateCertainty.Known as const, value, basis: PhysicalBasis.OperatorDeclared as const,
    evidence_ids: [declaration], device_state_version: 1, candidate: null, unknown_reason: null });
  const device = { ...base.device, version: 1 as const, value: { ...base.device.value, protocol_state_version: 4,
    comm_state: CommunicationState.Synced as const, communication_generation: generation, armed: known(true), mode: MotionMode.Idle as const,
    resources: { ...base.device.value.resources, UV: { resource_version: 2, reference: known(ReferenceKind.Manual as const),
      position: known(0), board_position: known(0), counter_source: CounterSource.Command as const, stopped: known(true) } },
    capabilities: { ...base.device.value.capabilities, UV: known(true) } } };
  const inventory = base.inventories.find((entry) => entry.entity_id === base.task.value.snapshot.bindings.uv_pump);
  if (!inventory || inventory.value.knowledge !== StateCertainty.Known) throw new Error("Missing UV inventory.");
  const inventoryValue = inventory.value;
  const action = { action: ActionType.Uv, volume_ml: 0.00875 } as const;
  const calibration = base.task.value.snapshot.calibrations.UV;
  const task: Extract<TaskBusinessDraft, { event_type: JournalEventType.TaskAccepted }>["changes"][0]["replacement"] = {
    ...base.task, version: 1, value: { ...base.task.value, status: TaskStatus.Accepted, task_version: 1, plan_revision: 1,
      progress_seq: 0, action_index: 0, progress: null, pause: null, inflight_unit: null, started_at: null, finished_at: null, cancel_intent: false,
      plan: { move_list: [action], initial_volumes_ml: {} }, budgets: [{ action_id: fixtureId(201), action_index: 0,
        budget_nl: "8750", used_steps: "0", reserved_steps: "0", calibration_id: calibration.calibration_id,
        calibration_version: calibration.version }] } };
  const initialization: SimulationInitializationDraft = { event_type: JournalEventType.SimulationInitialized, commit_id: fixtureId(601),
    correlation: { operation_id: fixtureId(600) }, input_event_ids: [], settlement_keys: [],
    payload: { operation: SimulationOperation.Initialize, mock: true, initialization_evidence_id: declaration, snapshot: task.value.snapshot },
    changes: [{ entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: 0, replacement: device },
      ...base.inventories.map((entry) => ({ entity_kind: EntityKind.Inventory as const, entity_id: entry.entity_id,
        expected_version: 0 as const, replacement: { ...entry, version: 1 as const } }))] };
  const acceptance: TaskBusinessDraft = { event_type: JournalEventType.TaskAccepted, commit_id: fixtureId(602),
    correlation: { task_id: task.entity_id, operation_id: fixtureId(603) }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: 0, replacement: task }],
    payload: { operation: TaskCommitOperation.Accept, phase: null, action_result: null, submitted_plan: { move_list: [action] } } };
  const context = { ...base, device, task: { ...task, value: { ...task.value, status: TaskStatus.Running as const, started_at: task.value.created_at } }, execution_identity: execution };
  const command = new UvAction();
  const progress = command.initialProgress(action, { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202) }, context);
  const unit = command.next(action, progress, context);
  if (unit.kind !== ExecutionUnitKind.Device || unit.next_progress.action !== ActionType.Uv) throw new Error("Expected UV device unit.");
  const pumpProgress = unit.next_progress;
  const correlation = { task_id: task.entity_id, action_id: fixtureId(201), unit_id: execution.unit_id, operation_id: execution.operation_id };
  const unconfirmed = <T>(physical: ReturnType<typeof known<T>>) => ({ knowledge: StateCertainty.Unknown as const, value: null, basis: null,
    evidence_ids: [] as string[], device_state_version: 2, unknown_reason: PhysicalUnknownReason.OperationUnknown as const,
    candidate: { value: physical.value, basis: physical.basis, evidence_ids: physical.evidence_ids, device_state_version: 1 } });
  const reserve: SimulationEffectDraft = { event_type: JournalEventType.EffectCommitted, commit_id: fixtureId(604), correlation,
    input_event_ids: [], settlement_keys: [singleMemberSettlementKey(execution.operation_id, EffectCommitPhase.Reserve)],
    payload: { operation: TaskCommitOperation.Advance, phase: EffectCommitPhase.Reserve, action_result: null }, changes: [
      { entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: 1, replacement: { ...task, version: 2,
        value: { ...context.task.value, task_version: 2, progress_seq: 1, progress: { ...progress, pending_unit_id: unit.unit_id },
          inflight_unit: unit, budgets: task.value.budgets.map((budget) => ({ ...budget, reserved_steps: "500" })) } } },
      { entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: 1, replacement: { ...device, version: 2,
        value: { ...device.value, device_state_version: 2, resources: { ...device.value.resources, UV: { ...device.value.resources.UV,
          position: unconfirmed(device.value.resources.UV.position), board_position: unconfirmed(device.value.resources.UV.board_position),
          stopped: unconfirmed(device.value.resources.UV.stopped) } } } } },
      { entity_kind: EntityKind.Inventory, entity_id: inventory.entity_id, expected_version: 1, replacement: { ...inventory, version: 2,
        value: { ...inventoryValue, reserved: { numerator: "8750", denominator: "1" } } } },
    ] };
  const intent: Extract<FactDraft, { event_type: JournalEventType.SendIntent }> = { event_type: JournalEventType.SendIntent,
    correlation: { ...correlation, communication_generation: generation, pico_request_id: 5 }, payload: {
      operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command, communication_generation: generation,
      pico_request_id: 5, frame: "5 PMOVE UV 500 500 2 0 60000", resources: [DeviceResource.Uv], member_effects: unit.member_effects,
      snapshot_refs: { config_hash: task.value.snapshot.content_hash, layout_hash: task.value.snapshot.content_hash,
        calibration_hash: task.value.snapshot.content_hash }, reservation_commit_ids: [reserve.commit_id], target_operation_id: null,
    } };
  const observation: Extract<FactDraft, { event_type: JournalEventType.DeviceObservation }> = { event_type: JournalEventType.DeviceObservation, correlation: intent.correlation,
    payload: { fact_key: `${unit.operation_id}/terminal`, operation_id: unit.operation_id, originating_service_instance_id: instance,
      originating_communication_generation: generation, observed_communication_generation: generation, pico_request_id: 5,
      evidence_id: fixtureId(306), observed_at: "1970-01-01T00:00:01.500Z", observation: { kind: ObservationKind.Terminal, result: {
        operation: NativeOperation.PumpMove, result_code: TerminalCode.Ok, reason: "NONE", effect: Effect.Full, basis: EvidenceBasis.Software,
        payload: { resource_version: 4, requested_steps: 500, sent_steps: 500, board_delta: 500 } } } } };
  const settlement = (event_id: string): SimulationEffectDraft => {
    const done = { ...pumpProgress, stage: UvStage.Done as const, completed: true as const, node_index: 2 };
    const confirmed = <T>(value: T) => ({ ...known(value), basis: PhysicalBasis.CommandDerived as const, evidence_ids: [event_id], device_state_version: 3 });
    return { event_type: JournalEventType.EffectCommitted, commit_id: fixtureId(605), correlation, input_event_ids: [event_id],
      settlement_keys: [singleMemberSettlementKey(unit.operation_id, EffectCommitPhase.Settle)], payload: { operation: TaskCommitOperation.Advance, phase: EffectCommitPhase.Settle,
        action_result: { schema_version: 1, completed_at: observation.payload.observed_at, progress: done, evidence_ids: [event_id] } },
      changes: [
        { ...reserve.changes[0], expected_version: 2, replacement: { ...task, version: 3, value: { ...reserve.changes[0].replacement.value,
          status: TaskStatus.Succeeded, task_version: 3, progress_seq: 2, progress: done, inflight_unit: null,
          finished_at: observation.payload.observed_at, updated_at: observation.payload.observed_at,
          budgets: task.value.budgets.map((budget) => ({ ...budget, used_steps: "500", reserved_steps: "0" })) } } },
        { ...reserve.changes[1], expected_version: 2, replacement: { ...device, version: 3, value: { ...device.value, device_state_version: 3,
          resources: { ...device.value.resources, UV: { ...device.value.resources.UV, resource_version: 4,
            position: confirmed(500), board_position: confirmed(500), stopped: confirmed(true) } } } } },
        { ...reserve.changes[2], expected_version: 2, replacement: { ...inventory, version: 3,
          value: { ...inventoryValue, remaining: { numerator: "99991250", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } } } },
      ] };
  };
  return { initialization, acceptance, reserve, intent, observation, settlement };
}
function setup() {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec();
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, service_instance_id: instance, segment_id: fixtureId(802),
    initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, enable_simulation_commits: true,
    recorded_at: () => "1970-01-01T00:00:02.000Z" });
  return { files, codec, writer };
}
async function reserved() {
  const state = setup(), drafts = scenario();
  expect((await state.writer.commit(drafts.initialization)).status).toBe("durable");
  expect((await state.writer.commit(drafts.acceptance)).status).toBe("durable");
  expect((await state.writer.commit(drafts.reserve)).status).toBe("durable");
  expect((await state.writer.recordFact(drafts.intent)).status).toBe("durable");
  return { ...state, ...drafts };
}
function views(writer: AuthoritativeJournalStore) {
  return [writer.readTask(fixtureId(203)), writer.readDevice(fixtureId(204)), writer.readInventory(fixtureId(44))];
}
function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("simulation journal replay", () => {
  function lines(bytes: Buffer): Buffer[] { return bytes.toString("utf8").split("\n").slice(0, -1).map(line => Buffer.from(`${line}\n`)); }
  function rebuilt(replay: SimulationJournalReplay) { return [replay.readTask(fixtureId(203)), replay.readDevice(fixtureId(204)), replay.readInventory(fixtureId(44))]; }

  it("reconstructs settled entities and commit indexes from the verified chain", async () => {
    const state = await reserved(), saved = await state.writer.recordFact(state.observation);
    if (saved.status !== WriteStatus.Durable) throw new Error("Observation was not durable.");
    const draft = state.settlement(saved.receipt.event_id);
    expect((await state.writer.commit(draft)).status).toBe("durable");
    const replay = new SimulationJournalReplay(9);
    for (const line of lines(state.files.bytes)) replay.consumeLine(line, fixtureId(802));
    expect(rebuilt(replay)).toEqual(views(state.writer));
    expect(replay.status()).toMatchObject({ status: "verified_prefix", last_verified_boundary: { record_seq: 6, storage_epoch: 9 }, error: null });
    const previous = replay.status().last_verified_boundary;
    if (!previous) throw new Error("Missing replay boundary.");
    const { event_type, correlation, payload, ...fields } = draft;
    const repeated = state.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
      record_seq: 7, prev_record_hash: previous.record_hash, event_id: fixtureId(813), service_instance_id: instance,
      segment_id: fixtureId(802), recorded_at: "1970-01-01T00:00:03.000Z" });
    replay.consumeLine(repeated.bytes, fixtureId(802));
    expect(rebuilt(replay)).toEqual(views(state.writer));
    const copy = replay.readInventory(fixtureId(44));
    if (!copy || copy.value.remaining === null) throw new Error("Missing rebuilt inventory.");
    Reflect.set(copy.value.remaining, "numerator", "0");
    expect(replay.readInventory(fixtureId(44))?.value.remaining).toEqual({ numerator: "99991250", denominator: "1" });
    expect(replay).not.toHaveProperty("commit");
  });

  it("preserves reservations when a successful fact has no settlement", async () => {
    const state = await reserved();
    expect((await state.writer.recordFact(state.observation)).status).toBe("durable");
    const before = Buffer.from(state.files.bytes), replay = new SimulationJournalReplay(2);
    for (const line of lines(before)) replay.consumeLine(line, fixtureId(802));
    expect(rebuilt(replay)).toEqual(views(state.writer));
    expect(replay.readTask(fixtureId(203))?.value).toMatchObject({ status: "running", inflight_unit: { operation_id: execution.operation_id },
      budgets: [{ reserved_steps: "500", used_steps: "0" }] });
    expect(replay.readInventory(fixtureId(44))?.value.reserved).toEqual({ numerator: "8750", denominator: "1" });
    expect(state.files.bytes).toEqual(before);
  });

  it("rejects hash-valid business corruption and permanently retains the verified prefix", async () => {
    const state = await reserved(), saved = await state.writer.recordFact(state.observation);
    if (saved.status !== WriteStatus.Durable) throw new Error("Observation was not durable.");
    const replay = new SimulationJournalReplay(2);
    for (const line of lines(state.files.bytes)) replay.consumeLine(line, fixtureId(802));
    const before = rebuilt(replay), previous = replay.status().last_verified_boundary;
    if (!previous) throw new Error("Missing replay boundary.");
    const { event_type, correlation, payload, ...fields } = state.settlement(fixtureId(999));
    const invalid = state.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
      record_seq: 6, prev_record_hash: previous.record_hash, event_id: fixtureId(814), service_instance_id: instance,
      segment_id: fixtureId(802), recorded_at: "1970-01-01T00:00:03.000Z" });
    expect(() => replay.consumeLine(invalid.bytes, fixtureId(802))).toThrow("Effect reservation or durable fact identities do not match.");
    expect(replay.status()).toMatchObject({ status: "rejected", error: { code: "invalid_commit" }, last_verified_boundary: previous });
    expect(rebuilt(replay)).toEqual(before);
    expect(() => replay.consumeLine(invalid.bytes, fixtureId(802))).toThrow("Effect reservation or durable fact identities do not match.");
    expect(rebuilt(replay)).toEqual(before);
  });

  it("requires segment identity and LF while preserving the recorded hash", async () => {
    const state = setup(), drafts = scenario();
    expect((await state.writer.commit(drafts.initialization)).status).toBe("durable");
    const line = lines(state.files.bytes)[0];
    if (!line) throw new Error("Missing initialization line.");
    const wrongSegment = new SimulationJournalReplay(1);
    expect(() => wrongSegment.consumeLine(line, fixtureId(999))).toThrow("another segment");
    expect(wrongSegment.readDevice(fixtureId(204))).toBeNull();
    expect(() => new SimulationJournalReplay(1).consumeLine(line.subarray(0, -1), fixtureId(802))).toThrow("lacks LF");
    const damaged = Buffer.from(line), marker = '"record_hash":"', start = damaged.indexOf(marker) + marker.length;
    damaged[start] = damaged[start] === 48 ? 49 : 48;
    const corrupt = new SimulationJournalReplay(1);
    expect(corrupt.consumeLine(damaged, fixtureId(802)).record_hash).toBe(JSON.parse(damaged.toString()).record_hash);
    expect(corrupt.status()).toMatchObject({ status: "verified_prefix", last_verified_boundary: { record_seq: 1 } });
  });
});

describe("unified simulation business journal", () => {
  it("persists initialization, acceptance, reserve and settlement on one verified chain", async () => {
    const state = await reserved();
    const saved = await state.writer.recordFact(state.observation);
    if (saved.status !== WriteStatus.Durable) throw new Error("Observation was not durable.");
    const draft = state.settlement(saved.receipt.event_id);
    expect((await state.writer.commit(draft)).status).toBe("durable");
    expect(views(state.writer)).toEqual(draft.changes.map((change) => change.replacement));
    let boundary = { record_seq: 0, record_hash: GENESIS_HASH };
    const events = state.files.bytes.toString("utf8").trimEnd().split("\n").map((line) => {
      const record = state.codec.verifyLine(Buffer.from(`${line}\n`), boundary);
      boundary = record;
      return record.event_type;
    });
    expect(events).toEqual(["simulation_initialized", "task_accepted", "effect_committed", "send_intent", "device_observation", "effect_committed"]);
    const copy = state.writer.readInventory(fixtureId(44));
    if (!copy) throw new Error("Missing inventory.");
    Reflect.set(copy.value.reserved, "numerator", "999");
    expect(state.writer.readInventory(fixtureId(44))?.value.reserved.numerator).toBe("0");
  });

  it("checks every version, durable fact binding and settlement identity before atomic publication", async () => {
    const state = await reserved(), before = views(state.writer), bytes = state.files.bytes.length;
    expect(await state.writer.commit(state.reserve)).toMatchObject({ status: "already_committed", commit_id: state.reserve.commit_id });
    expect(await state.writer.commit({ ...state.reserve, commit_id: fixtureId(610) })).toMatchObject({ status: "rejected", code: "identity_conflict" });
    expect(await state.writer.commit({ ...state.reserve, payload: { ...state.reserve.payload, action_result: null }, correlation: {
      ...state.reserve.correlation, unit_id: fixtureId(999) } })).toMatchObject({ status: "rejected", code: "identity_conflict" });
    expect(await state.writer.commit(state.settlement(fixtureId(999)))).toMatchObject({ status: "rejected", code: "identity_conflict" });
    expect(views(state.writer)).toEqual(before);
    expect(state.files.bytes.length).toBe(bytes);
    const wrongFacts = [
      { ...state.observation, payload: { ...state.observation.payload, operation_id: fixtureId(999) } },
      { ...state.observation, payload: { ...state.observation.payload, originating_service_instance_id: fixtureId(999) } },
      { ...state.observation, payload: { ...state.observation.payload, originating_communication_generation: fixtureId(999) } },
      { ...state.observation, payload: { ...state.observation.payload, pico_request_id: 6 } },
    ];
    for (const fact of wrongFacts) {
      const saved = await state.writer.recordFact(fact);
      if (saved.status !== WriteStatus.Durable) throw new Error("Observation was not durable.");
      expect(await state.writer.commit(state.settlement(saved.receipt.event_id))).toMatchObject({ status: "rejected", code: "identity_conflict" });
    }
    const saved = await state.writer.recordFact(state.observation);
    if (saved.status !== WriteStatus.Durable) throw new Error("Observation was not durable.");
    const draft = state.settlement(saved.receipt.event_id);
    for (const index of [0, 1, 2]) {
      const badVersion = { ...draft, changes: draft.changes.map((change, position) => position === index ? { ...change, expected_version: 1 } : change) };
      expect(await state.writer.commit(badVersion)).toMatchObject({ status: "rejected", code: "version_conflict" });
      expect(views(state.writer)).toEqual(before);
    }
    const first = await state.writer.commit(draft), repeated = await state.writer.commit(draft);
    if (first.status !== WriteStatus.Durable) throw new Error("Settlement was not durable.");
    expect(repeated).toEqual({ status: "already_committed", commit_id: draft.commit_id, receipt: first.receipt });
    expect(await state.writer.commit({ ...draft, commit_id: fixtureId(611) })).toMatchObject({ status: "rejected", code: "identity_conflict" });
  });

  it("keeps old entities while syncing, freezes on sync failure and never indexes failed facts", async () => {
    const state = await reserved();
    const saved = await state.writer.recordFact(state.observation);
    if (saved.status !== WriteStatus.Durable) throw new Error("Observation was not durable.");
    const before = views(state.writer), entered = gate(), release = gate();
    state.files.beforeSync = async () => { entered.release(); await release.promise; };
    state.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
      message: "Injected sync failure.", write_outcome: WriteOutcome.Uncertain };
    const pending = state.writer.commit(state.settlement(saved.receipt.event_id));
    await entered.promise;
    expect(views(state.writer)).toEqual(before);
    release.release();
    expect(await pending).toMatchObject({ status: "storage_fault", write_outcome: "uncertain" });
    expect(views(state.writer)).toEqual(before);
    expect(await state.writer.commit(state.settlement(saved.receipt.event_id))).toMatchObject({ status: "storage_fault" });
    const failed = await reserved();
    const remembered = vi.spyOn(BusinessCommitState.prototype, "rememberDurableFact");
    try {
      failed.files.syncFault = state.files.syncFault;
      expect(await failed.writer.recordFact(failed.observation)).toMatchObject({ status: "storage_fault" });
      expect(remembered).not.toHaveBeenCalled();
      expect(views(failed.writer).map((entity) => entity?.version)).toEqual([2, 2, 2]);
    } finally { remembered.mockRestore(); }
  });
});

describe("recovery business commit", () => {
  function recovery(state: Awaited<ReturnType<typeof reserved>>) {
    const task = state.writer.readTask(fixtureId(203)), device = state.writer.readDevice(fixtureId(204));
    const inventory = state.writer.readInventory(fixtureId(44)), previous = state.writer.status().last_durable_boundary;
    if (!task || !device || !inventory || !previous) throw new Error("Missing recovery source.");
    return recoveryCommitFixture({ recovery_event_id: fixtureId(850), now_ms: 3000, device, tasks: [task], inventories: [inventory] },
      previous, fixtureId(851), fixtureId(852)).draft;
  }
  function rebuilt(bytes: Buffer) {
    const replay = new SimulationJournalReplay(2);
    for (const line of bytes.toString("utf8").split("\n").slice(0, -1)) replay.consumeLine(Buffer.from(`${line}\n`), fixtureId(802));
    return replay;
  }

  it("publishes and replays the complete recovery once, retaining in-flight budgets and reservations", async () => {
    const state = await reserved(), draft = recovery(state), saved = await state.writer.commit(draft);
    expect(saved).toMatchObject({ status: "durable", receipt: { event_id: draft.payload.recovery_event_id, record_seq: 5 } });
    expect(state.writer.readTask(fixtureId(203))?.value).toMatchObject({ status: "interrupted",
      budgets: [{ reserved_steps: "500", used_steps: "0" }], inflight_unit: { operation_id: execution.operation_id } });
    expect(state.writer.readInventory(fixtureId(44))?.value).toMatchObject({ remaining: null, reserved: { numerator: "8750", denominator: "1" } });
    expect(state.writer.readDevice(fixtureId(204))?.value).toMatchObject({ communication_generation: null,
      resources: { UV: { position: { knowledge: "unknown", evidence_ids: expect.arrayContaining([draft.payload.recovery_event_id]) } } } });
    const bytes = Buffer.from(state.files.bytes), replay = rebuilt(bytes);
    expect([replay.readTask(fixtureId(203)), replay.readDevice(fixtureId(204)), replay.readInventory(fixtureId(44))]).toEqual(views(state.writer));
    expect(replay.status()).toMatchObject({ status: "verified_prefix", last_verified_boundary: { event_id: draft.payload.recovery_event_id, record_seq: 5 } });
    expect(await state.writer.commit(draft)).toEqual({ status: "already_committed", commit_id: draft.commit_id,
      receipt: saved.status === WriteStatus.Durable ? saved.receipt : null });
    expect(state.files.bytes).toEqual(bytes);
  });

  it("rejects budget changes, released source reservations and omitted active tasks before writing", async () => {
    const state = await reserved(), draft = recovery(state), before = views(state.writer), bytes = Buffer.from(state.files.bytes);
    const budget = draft.changes.map(change => change.entity_kind !== EntityKind.Task ? change : { ...change,
      replacement: { ...change.replacement, value: { ...change.replacement.value,
        budgets: change.replacement.value.budgets.map(value => ({ ...value, reserved_steps: "0" })) } } });
    const released = draft.changes.map(change => change.entity_kind !== EntityKind.Inventory ? change : { ...change,
      replacement: { ...change.replacement, value: { ...change.replacement.value, reserved: { numerator: "0", denominator: "1" } } } });
    for (const changes of [budget, released, draft.changes.filter(change => change.entity_kind !== EntityKind.Task)]) {
      expect(await state.writer.commit({ ...draft, changes })).toMatchObject({ status: "rejected", code: "identity_conflict" });
      expect(views(state.writer)).toEqual(before);
      expect(state.files.bytes).toEqual(bytes);
    }
    const { event_type, correlation, payload, ...fields } = draft;
    const forged = state.codec.encode({ event_type, correlation, payload: { ...payload, ...fields, changes: released } }, {
      event_id: draft.payload.recovery_event_id, record_seq: 5, prev_record_hash: draft.payload.previous_boundary.record_hash,
      service_instance_id: instance, segment_id: fixtureId(802), recorded_at: "1970-01-01T00:00:03.000Z" });
    const replay = rebuilt(bytes), previous = replay.status().last_verified_boundary;
    expect(() => replay.consumeLine(forged.bytes, fixtureId(802))).toThrow("Recovery changes do not match the committed state.");
    expect(replay.status()).toMatchObject({ status: "rejected", last_verified_boundary: previous });
    expect([replay.readTask(fixtureId(203)), replay.readDevice(fixtureId(204)), replay.readInventory(fixtureId(44))]).toEqual(before);
  });

  it("rejects a predecessor advanced by a durable fact while keeping the writer healthy", async () => {
    const state = await reserved(), draft = recovery(state), before = views(state.writer);
    expect((await state.writer.recordFact(state.observation)).status).toBe("durable");
    const bytes = Buffer.from(state.files.bytes);
    expect(await state.writer.commit(draft)).toMatchObject({ status: "rejected", message: "Recovery predecessor is no longer current." });
    expect(state.files.bytes).toEqual(bytes);
    expect(views(state.writer)).toEqual(before);
    expect(state.writer.status().fault).toBeNull();
  });

  it("keeps every old entity until recovery sync finishes", async () => {
    const state = await reserved(), draft = recovery(state), before = views(state.writer), entered = gate(), release = gate();
    state.files.beforeSync = async () => { entered.release(); await release.promise; };
    const pending = state.writer.commit(draft);
    await entered.promise;
    expect(views(state.writer)).toEqual(before);
    release.release();
    expect((await pending).status).toBe("durable");
    expect(state.writer.readTask(fixtureId(203))?.value.status).toBe("interrupted");
  });

  it("freezes on recovery sync failure without publishing candidate entities", async () => {
    const state = await reserved(), before = views(state.writer);
    state.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
      message: "Injected recovery sync failure.", write_outcome: WriteOutcome.Uncertain };
    const draft = recovery(state);
    expect(await state.writer.commit(draft)).toMatchObject({ status: "storage_fault", write_outcome: "uncertain", attempted_event_id: draft.payload.recovery_event_id });
    expect(views(state.writer)).toEqual(before);
    expect(state.writer.status()).toMatchObject({ storage_epoch: 2, last_durable_boundary: { record_seq: 4 } });
  });

  it("binds the record envelope to the preallocated event and predecessor", async () => {
    const state = await reserved(), draft = recovery(state), { event_type, correlation, payload, ...fields } = draft;
    const record = { event_type, correlation, payload: { ...payload, ...fields } };
    const metadata = { event_id: draft.payload.recovery_event_id, record_seq: 5, prev_record_hash: draft.payload.previous_boundary.record_hash,
      service_instance_id: instance, segment_id: fixtureId(802), recorded_at: "1970-01-01T00:00:03.000Z" };
    expect(() => state.codec.encode(record, { ...metadata, event_id: fixtureId(853) })).toThrow();
    expect(state.codec.encode(record, { ...metadata, prev_record_hash: "1".repeat(64) }).record.prev_record_hash).toBe("1".repeat(64));
    expect(() => state.codec.encode(record, { ...metadata, record_seq: 6 })).toThrow();
  });

  function restoration(state: Awaited<ReturnType<typeof reserved>>) {
    const source = rebuilt(state.files.bytes).finalizeForRecovery(), files = new MemoryJournalFiles();
    const options = { files, handle: files.handle, codec: state.codec, service_instance_id: fixtureId(855), segment_id: fixtureId(856),
      initial_offset: 0, last_durable_boundary: source.status().last_verified_boundary, storage_epoch: 2,
      enable_simulation_commits: true, recovery_source: source, event_id: () => fixtureId(859) };
    return { source, files, options };
  }
  it("transfers entities and all causal indexes, opening writes only after the new recovery is synced", async () => {
    const state = await reserved(), saved = await state.writer.recordFact(state.observation);
    if (saved.status !== WriteStatus.Durable) throw new Error("Missing source observation.");
    const before = views(state.writer), original = Buffer.from(state.files.bytes), restored = restoration(state);
    const writer = new AuthoritativeJournalStore(restored.options);
    expect(views(writer)).toEqual(before);
    const repeated = await writer.commit(state.reserve);
    expect(repeated).toMatchObject({ status: "already_committed", receipt: { record_seq: 3, storage_epoch: 2 } });
    if (repeated.status !== WriteStatus.AlreadyCommitted) throw new Error("Missing restored commit.");
    expect(Object.isFrozen(repeated.receipt)).toBe(true);
    expect(await writer.commit({ ...state.reserve, commit_id: fixtureId(857) })).toMatchObject({ status: "rejected", message: "Settlement identity already committed." });
    expect(await writer.commit(state.settlement(saved.receipt.event_id))).toMatchObject({ status: "rejected", message: "A recovery commit is required before business writes." });
    expect(await writer.recordFact(state.observation)).toMatchObject({ status: "rejected" });
    expect(restored.files.bytes.length).toBe(0);
    const entered = gate(), release = gate();
    restored.files.beforeSync = async () => { entered.release(); await release.promise; };
    const draft = recovery({ ...state, writer }), pending = writer.commitRecovery({ recovery_event_id: draft.payload.recovery_event_id,
      commit_id: draft.commit_id, operation_id: draft.correlation.operation_id!, now_ms: draft.payload.now_ms });
    await entered.promise;
    expect(writer.status().recovery_pending).toBe(true);
    expect(views(writer)).toEqual(before);
    release.release();
    expect(await pending).toMatchObject({ status: "durable", receipt: { record_seq: 6, segment_id: fixtureId(856), event_id: draft.payload.recovery_event_id } });
    expect(writer.status().recovery_pending).toBe(false);
    expect(writer.readTask(fixtureId(203))?.value).toMatchObject({ status: TaskStatus.Interrupted, budgets: [{ reserved_steps: "500" }] });
    expect(writer.readInventory(fixtureId(44))?.value).toMatchObject({ reserved: { numerator: "8750", denominator: "1" } });
    expect(await writer.commitRecovery({ recovery_event_id: fixtureId(861), commit_id: fixtureId(862), operation_id: fixtureId(863), now_ms: 4000 }))
      .toMatchObject({ status: WriteStatus.Rejected });
    expect((await writer.recordFact(state.observation)).status).toBe("durable");
    expect(views(state.writer)).toEqual(before);
    expect(state.files.bytes).toEqual(original);
    expect(restored.source.readTask(fixtureId(203))).toEqual(before[0]);
    expect(() => restored.source.consumeLine(Buffer.from("{}\n"), fixtureId(802))).toThrow("sealed");
    const replay = new SimulationJournalReplay(3);
    for (const [bytes, segment] of [[original, fixtureId(802)], [restored.files.bytes, fixtureId(856)]] as const) {
      for (const line of bytes.toString("utf8").split("\n").slice(0, -1)) replay.consumeLine(Buffer.from(`${line}\n`), segment);
    }
    expect([replay.readTask(fixtureId(203)), replay.readDevice(fixtureId(204)), replay.readInventory(fixtureId(44))]).toEqual(views(writer));
  });
  it("checks the epoch, complete boundary and historical segment before consuming the source once", async () => {
    const state = await reserved(), restored = restoration(state), boundary = restored.options.last_durable_boundary;
    if (!boundary) throw new Error("Missing restored boundary.");
    for (const changes of [{ storage_epoch: 3 }, { last_durable_boundary: { ...boundary, record_hash: "1".repeat(64) } }, { segment_id: fixtureId(802) }]) {
      expect(() => new AuthoritativeJournalStore({ ...restored.options, ...changes })).toThrow("does not match");
    }
    expect(new AuthoritativeJournalStore(restored.options).status().recovery_pending).toBe(true);
    expect(() => new AuthoritativeJournalStore(restored.options)).toThrow("not available");
  });
  it("does not open recovery admission for an old recovery commit receipt", async () => {
    const state = await reserved(), draft = recovery(state);
    expect((await state.writer.commit(draft)).status).toBe("durable");
    const restored = restoration(state), writer = new AuthoritativeJournalStore(restored.options);
    expect((await writer.commit(draft)).status).toBe("already_committed");
    expect(writer.status().recovery_pending).toBe(true);
    expect(await writer.recordFact(state.observation)).toMatchObject({ status: "rejected" });
    expect(restored.files.bytes.length).toBe(0);
  });
  it("retains recovery admission and old entities after a restored writer sync failure", async () => {
    const state = await reserved(), before = views(state.writer), restored = restoration(state), writer = new AuthoritativeJournalStore(restored.options);
    restored.files.syncFault = { operation: "sync", phase: "sync", code: "disk_failure", platform_code: null,
      message: "Injected restored writer failure.", write_outcome: WriteOutcome.Uncertain };
    expect(await writer.commit(recovery({ ...state, writer }))).toMatchObject({ status: "storage_fault", write_outcome: "uncertain" });
    expect(writer.status()).toMatchObject({ recovery_pending: true, storage_epoch: 3 });
    expect(views(writer)).toEqual(before);
    expect(restored.source.readTask(fixtureId(203))).toEqual(before[0]);
  });
});
