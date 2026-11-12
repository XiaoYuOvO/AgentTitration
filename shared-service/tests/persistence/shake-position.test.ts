import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ShakeProgressSchema, ShakeStage } from "../../../contracts/src/action-progress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteStatus } from "../../../contracts/src/journal.js";
import type { FactDraft } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { positionEffectDraft } from "../../src/application/tasks/position-effect-draft.js";
import { createPositionReservation, preparePositionAdvance } from "../../src/application/tasks/position-reservation.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { JournalWriter } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { MemoryJournalFiles } from "../fixtures/journal-files.js";
import { createWaterPositionContext, waterPositionBinding } from "../fixtures/water-position.js";
import { seedWaterPosition } from "../fixtures/water-position-store.js";

const segment = fixtureId(9100), hash = (input: object) => createHash("sha256").update(canonicalJson(input)).digest("hex");
function fixture(direction = AxisDirection.Positive) {
  const base = createWaterPositionContext(), { content_hash: _hash, ...content } = base.task.value.snapshot;
  const next = { ...content, actions: { ...content.actions, shake: { ...content.actions.shake, dwell_ms: 25 } },
    resource_profiles: { ...content.resource_profiles, RACK: { ...content.resource_profiles.RACK, direction } } };
  const axis = base.device.value.resources.Z;
  if (axis.position.knowledge !== PhysicalKnowledge.Known || axis.board_position.knowledge !== PhysicalKnowledge.Known) throw new Error("Known fixture required.");
  return { ...base, task: { ...base.task, value: { ...base.task.value, budgets: [],
    plan: { move_list: [{ action: ActionType.Shake, cycles: 2 }], initial_volumes_ml: {} }, snapshot: { ...next, content_hash: hash(next) },
    progress: { schema_version: 1, action: ActionType.Shake, action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202), node_index: 0,
      completed: false, stage: ShakeStage.Inspect, pending_unit_id: null, cycle_index: 0, cycle_count: 2, deadline_at: null, origin_steps: null,
      dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] } } } },
    device: { ...base.device, value: { ...base.device.value, capabilities: { ...base.device.value.capabilities, RACK: base.device.value.capabilities.Z },
      resources: { ...base.device.value.resources, RACK: { ...axis, position: { ...axis.position, value: 200 }, board_position: { ...axis.board_position, value: 200 } } } } } } as const;
}
async function setup(direction = AxisDirection.Positive) {
  const files = new MemoryJournalFiles(), writer = new JournalWriter({ files, handle: files.handle, codec: createSimulationJournalCodec(),
    initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, service_instance_id: waterPositionBinding.service_instance_id,
    segment_id: segment, enable_simulation_commits: true });
  const input = await seedWaterPosition(writer, fixture(direction));
  return { files, writer, input };
}
type State = Awaited<ReturnType<typeof setup>>;
function current(state: State, now_ms = 1500) {
  const task = state.writer.readTask(state.input.task.entity_id)!, device = state.writer.readDevice(state.input.device.entity_id)!;
  return { task, device, now_ms };
}
function candidate(state: State, ordinal = 1) {
  const input = current(state), execution_identity = { unit_id: fixtureId(9200 + ordinal), operation_id: fixtureId(9300 + ordinal) };
  const reservation = createPositionReservation({ ...input, execution_identity }), unit = reservation.unit;
  const correlation = { ...execution_identity, task_id: input.task.entity_id, action_id: unit.next_progress.action_id };
  const draft = positionEffectDraft(reservation.reservation, fixtureId(9400 + ordinal), correlation, input.now_ms);
  return { reservation, correlation, draft, ordinal };
}
type Candidate = ReturnType<typeof candidate>;
async function evidence(state: State, step: Candidate, unknown = false) {
  const { unit } = step.reservation, command = unit.command;
  if (command.operation !== NativeOperation.RackMove) throw new Error("RMOVE required.");
  const binding = { ...waterPositionBinding, unit_id: unit.unit_id, operation_id: unit.operation_id, pico_request_id: step.ordinal };
  const correlation = { ...step.correlation, communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id };
  const snapshot = state.input.task.value.snapshot, identity = { operation_id: unit.operation_id, evidence_id: fixtureId(9500 + step.ordinal),
    originating_service_instance_id: binding.service_instance_id, originating_communication_generation: binding.communication_generation,
    observed_communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id, observed_at: "1970-01-01T00:00:01.500Z" };
  const intent: FactDraft = { event_type: JournalEventType.SendIntent, correlation, payload: {
    operation_id: unit.operation_id, unit_id: unit.unit_id, command, communication_generation: binding.communication_generation, pico_request_id: binding.pico_request_id,
    frame: canonicalJson(command), resources: step.reservation.resources, member_effects: unit.member_effects, reservation_commit_ids: [step.draft.commit_id],
    target_operation_id: null, snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } } };
  const observation = { kind: ObservationKind.Terminal, result: { operation: NativeOperation.RackMove, result_code: unknown ? TerminalCode.Unknown : TerminalCode.Ok,
    effect: unknown ? Effect.Unknown : Effect.Full, basis: unknown ? EvidenceBasis.Unknown : EvidenceBasis.Software, reason: "NONE",
    payload: { resource_version: command.params.rack_version + 2, requested_steps: command.params.delta_steps,
      sent_steps: command.params.delta_steps, board_delta: unknown ? null : command.params.delta_steps } } } as const;
  const registration: FactDraft = { event_type: JournalEventType.ProtocolRegistered, correlation, payload: { ...identity, fact_key: `${unit.operation_id}/registered` } };
  for (const draft of [intent, registration]) expect((await state.writer.recordFact(draft)).status).toBe(WriteStatus.Durable);
  const result = await state.writer.recordFact({ event_type: JournalEventType.DeviceObservation, correlation,
    payload: { ...identity, fact_key: `${unit.operation_id}/terminal`, observation } });
  if (result.status !== WriteStatus.Durable) throw new Error("Durable observation required.");
  return { binding, saved: { receipt: result.receipt, fact: { ...identity, fact_key: `${unit.operation_id}/terminal`, event_id: result.receipt.event_id, observation } } };
}
function settle(state: State, step: Candidate, saved: Awaited<ReturnType<typeof evidence>>, now_ms = 1500) {
  const commit_id = fixtureId(9600 + step.ordinal);
  return positionEffectDraft(step.reservation.settle(current(state, now_ms), saved.binding, saved.saved, commit_id), commit_id, step.correlation, now_ms);
}
function replay(state: State) {
  const reader = new SimulationJournalReplay(2);
  for (const line of state.files.bytes.toString("utf8").trimEnd().split("\n")) reader.consumeLine(Buffer.from(`${line}\n`), segment);
  return reader;
}

describe("振荡固定起点与持久化往返", () => {
  it.each([AxisDirection.Positive, AxisDirection.Negative])("方向%d两次完整往返只在回程成功增加循环并可重放", async direction => {
    const state = await setup(direction), before = current(state), inventories = state.input.inventories.map(v => state.writer.readInventory(v.entity_id));
    for (let cycle = 0; cycle < 2; cycle++) {
      const out = candidate(state, cycle * 2 + 1);
      expect(out.reservation.resources).toEqual(["RACK"]);
      expect(out.reservation.unit.command).toMatchObject({ operation: NativeOperation.RackMove, params: { delta_steps: direction * 100 } });
      expect((await state.writer.commit(out.draft)).status).toBe(WriteStatus.Durable);
      expect(current(state).task.value.progress).toMatchObject({ origin_steps: 200, cycle_index: cycle });
      expect(current(state).device.value.resources.RACK.position).toMatchObject({ knowledge: "unknown", candidate: { value: 200 } });
      expect((await state.writer.commit(settle(state, out, await evidence(state, out), 2000 + cycle * 1000))).status).toBe(WriteStatus.Durable);
      const dwell = current(state), progress = dwell.task.value.progress;
      if (progress?.action !== ActionType.Shake || !progress.deadline_at) throw new Error("Dwell required.");
      expect(progress).toMatchObject({ stage: ShakeStage.Dwell, cycle_index: cycle, origin_steps: 200, pending_unit_id: null });
      const deadline = Date.parse(progress.deadline_at), advance_id = fixtureId(9700 + cycle), trace = { operation_id: fixtureId(9800 + cycle) };
      expect(deadline).toBe(2025 + cycle * 1000);
      expect(() => preparePositionAdvance({ ...dwell, now_ms: deadline - 1 }, advance_id, trace)).toThrow();
      const advance = preparePositionAdvance({ ...dwell, now_ms: deadline }, advance_id, trace);
      expect((await state.writer.commit(advance)).status).toBe(WriteStatus.Durable);
      expect(current(state).device).toEqual(dwell.device);
      const back = candidate(state, cycle * 2 + 2);
      expect(back.reservation.unit.command).toMatchObject({ params: { delta_steps: -direction * 100 } });
      expect((await state.writer.commit(back.draft)).status).toBe(WriteStatus.Durable);
      expect((await state.writer.commit(settle(state, back, await evidence(state, back), 2500 + cycle * 1000))).status).toBe(WriteStatus.Durable);
      expect(current(state).task.value.progress).toMatchObject({ origin_steps: 200, cycle_index: cycle + 1, cycle_count: 2 });
    }
    const final = current(state);
    expect(final.task.value).toMatchObject({ status: "running", inflight_unit: null, progress: { stage: ShakeStage.Done, completed: true } });
    expect(final.device.value.resources.RACK).toMatchObject({ resource_version: 10, position: { value: 200 }, board_position: { value: 200 }, stopped: { value: true } });
    expect(final.device.value.platform_version).toBe(before.device.value.platform_version);
    expect(final.device.value.liquid_path).toEqual(before.device.value.liquid_path);
    expect(state.input.inventories.map(v => state.writer.readInventory(v.entity_id))).toEqual(inventories);
    const reader = replay(state); expect(reader.readTask(final.task.entity_id)).toEqual(final.task); expect(reader.readDevice(final.device.entity_id)).toEqual(final.device);
  });
  it("篡改起点及循环不能写入，预留重放不提前确认成功", async () => {
    const state = await setup(), step = candidate(state), before = current(state);
    for (const key of ["origin_steps", "cycle_index"] as const) {
      const forged = structuredClone(step.draft); Reflect.set(forged.changes[0].replacement.value.progress!, key, 999);
      expect((await state.writer.commit(forged)).status).toBe(WriteStatus.Rejected); expect(current(state)).toEqual(before);
    }
    expect((await state.writer.commit(step.draft)).status).toBe(WriteStatus.Durable);
    const reader = replay(state); expect(reader.readTask(before.task.entity_id)).toEqual(current(state).task);
    expect(reader.readDevice(before.device.entity_id)).toEqual(current(state).device);
  });
  it("UNKNOWN事实不能冒充成功并保留在途预留", async () => {
    const state = await setup(), step = candidate(state); expect((await state.writer.commit(step.draft)).status).toBe(WriteStatus.Durable);
    const actual = await evidence(state, step, true), forged = structuredClone(actual);
    Reflect.set(forged.saved.fact.observation.result, "result_code", TerminalCode.Ok); Reflect.set(forged.saved.fact.observation.result, "effect", Effect.Full);
    Reflect.set(forged.saved.fact.observation.result, "basis", EvidenceBasis.Software);
    Reflect.set(forged.saved.fact.observation.result.payload, "board_delta", forged.saved.fact.observation.result.payload.requested_steps);
    const before = current(state); expect((await state.writer.commit(settle(state, step, forged))).status).toBe(WriteStatus.Rejected);
    expect(current(state)).toEqual(before); expect(replay(state).readTask(before.task.entity_id)?.value.inflight_unit).not.toBeNull();
  });
  it("成功结算同步失败时保留预留设备及父进度", async () => {
    const state = await setup(), step = candidate(state); expect((await state.writer.commit(step.draft)).status).toBe(WriteStatus.Durable);
    const draft = settle(state, step, await evidence(state, step)), before = current(state); state.files.throwSync = true;
    expect((await state.writer.commit(draft)).status).toBe(WriteStatus.StorageFault); expect(current(state)).toEqual(before);
  });
  it("旧进度可读取但缺少固定起点的活动阶段不能重新锚定", () => {
    const input = fixture(), { origin_steps: _origin, ...legacy } = input.task.value.progress;
    expect(createValidator(ShakeProgressSchema)(legacy).valid).toBe(true);
    expect(createPositionReservation({ ...input, task: { ...input.task, value: { ...input.task.value, progress: legacy } } }).unit.next_progress).toMatchObject({ origin_steps: 200 });
    expect(() => createPositionReservation({ ...input, task: { ...input.task, value: { ...input.task.value,
      progress: { ...legacy, stage: ShakeStage.Outward } } } })).toThrow();
  });
});
