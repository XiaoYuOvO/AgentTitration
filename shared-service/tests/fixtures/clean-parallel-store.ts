import { createHash } from "node:crypto";
import { expect } from "vitest";
import type { EffectReservation } from "../../src/infrastructure/persistence/reserved-effect-facts.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { cleanParallelEffectDraft } from "../../src/application/tasks/cleaning/clean-parallel-effect-draft.js";
import { CleanParallelReservation } from "../../src/application/tasks/cleaning/clean-parallel-transition.js";
import { intakePumpEffectDraft } from "../../src/application/tasks/primitives/intake-pump-effect-draft.js";
import { preCleanIntakePumpPolicy } from "../../src/application/tasks/primitives/intake-pump-execution-policy.js";
import { CleanWaitDecisionKind, prepareCleanWait } from "../../src/application/tasks/cleaning/clean-wait.js";
import { valveEffectDraft } from "../../src/application/tasks/primitives/valve-effect-draft.js";
import { preCleanValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import type { SavedPumpObservation } from "../../src/application/tasks/primitives/water-syringe-motion.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "./action-context.js";
import { createCleanIntakeValveContext } from "./clean-intake-pump.js";
import { cleanParallelBinding as binding, createCleanParallelFacts } from "./clean-parallel-pump.js";
import { MemoryJournalFiles } from "./journal-files.js";
import { seedWaterPosition } from "./water-position-store.js";
import { createWaterPumpObservation, waterPumpBinding } from "./water-pump.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";

export const parallelSegment = fixtureId(5000), parallelReserveId = fixtureId(5011), parallelSettleId = fixtureId(5012);
const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
type Reservation = Pick<EffectReservation, "unit" | "resources">;
async function store(fraction: boolean, independent: boolean) {
  const files = new MemoryJournalFiles(), codec = createSimulationJournalCodec(), raw = structuredClone(createCleanIntakeValveContext());
  if (independent) { Reflect.set(raw.task.value.snapshot.bindings, "water_pump", fixtureId(44));
    const { content_hash: _hash, ...content } = raw.task.value.snapshot; Reflect.set(raw.task.value.snapshot, "content_hash", hash(content)); }
  const water = raw.device.value.resources.SYRINGE, capability = raw.device.value.capabilities.SYRINGE;
  const device = { ...raw.device, value: { ...raw.device.value, resources: { ...raw.device.value.resources, WATER: structuredClone(water) },
    capabilities: { ...raw.device.value.capabilities, WATER: { ...capability }, PAR_SYRINGE_WATER: { ...capability } } } };
  if (fraction) {
    const stock = raw.inventories.find(value => value.value.source_id === raw.task.value.snapshot.bindings.water_pump);
    if (!stock) throw new Error("WATER stock required.");
    Reflect.set(stock.value, "remaining", { numerator: "20250001", denominator: "3" }); Reflect.set(stock.value, "reserved", { numerator: "1", denominator: "3" });
  }
  const writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec, initial_offset: 0, last_durable_boundary: null, storage_epoch: 1,
    service_instance_id: binding.service_instance_id, segment_id: parallelSegment, enable_simulation_commits: true });
  const input = await seedWaterPosition(writer, { ...raw, device });
  const inventories = () => input.inventories.map(value => { const current = writer.readInventory(value.entity_id); if (!current) throw new Error("Inventory required."); return current; });
  const current = (now_ms = 7000, source_id = input.task.value.snapshot.bindings.water_pump) => {
    const task = writer.readTask(input.task.entity_id), device = writer.readDevice(input.device.entity_id), inventory = writer.readInventory(source_id);
    if (!task || !device || !inventory) throw new Error("Current entities required."); return { task, device, inventory, now_ms };
  };
  return { files, codec, writer, input, current, inventories };
}
type Store = Awaited<ReturnType<typeof store>>;
export function parallelTrace(env: Store, reservation: Reservation, pico_request_id = binding.pico_request_id) {
  return { task_id: env.input.task.entity_id, action_id: reservation.unit.next_progress.action_id, unit_id: reservation.unit.unit_id,
    operation_id: reservation.unit.operation_id, communication_generation: binding.communication_generation, pico_request_id };
}
async function intent(env: Store, reservation: Reservation, reserve_id: string, good: SavedPumpObservation, pico_request_id: number, registered: boolean) {
  const correlation = parallelTrace(env, reservation, pico_request_id), unit = reservation.unit, snapshot = env.input.task.value.snapshot;
  expect((await env.writer.recordFact({ event_type: JournalEventType.SendIntent, correlation, payload: {
    operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command, communication_generation: binding.communication_generation, pico_request_id,
    frame: canonicalJson(unit.command), resources: reservation.resources, member_effects: unit.member_effects, reservation_commit_ids: [reserve_id], target_operation_id: null,
    snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } } })).status).toBe(WriteStatus.Durable);
  const { event_id: _event, observation: _observation, ...identity } = good.fact;
  if (registered) expect((await env.writer.recordFact({ event_type: JournalEventType.ProtocolRegistered, correlation,
    payload: { ...identity, pico_request_id, fact_key: `${unit.operation_id}/registered`, evidence_id: fixtureId(5100 + pico_request_id) } })).status).toBe(WriteStatus.Durable);
}
async function observed(env: Store, reservation: Reservation, good: SavedPumpObservation, pico_request_id: number, now_ms: number): Promise<SavedPumpObservation> {
  const { event_id: _event, ...original } = good.fact, payload = { ...original, pico_request_id, observed_at: new Date(now_ms).toISOString() };
  const saved = await env.writer.recordFact({ event_type: JournalEventType.DeviceObservation, correlation: parallelTrace(env, reservation, pico_request_id), payload });
  if (saved.status !== WriteStatus.Durable) throw new Error("Durable observation required."); return { receipt: saved.receipt, fact: { ...payload, event_id: saved.receipt.event_id } };
}
export async function cleanParallelStore(fraction = false, independent = false) {
  const env = await store(fraction, independent), clean_id = env.input.task.value.snapshot.bindings.syringe_clean;
  const valve = preCleanValvePolicy.createReservation({ ...env.current(1000), execution_identity: { unit_id: waterValveBinding.unit_id, operation_id: waterValveBinding.operation_id } }), valveTrace = parallelTrace(env, valve, 7);
  expect((await env.writer.commit(valveEffectDraft(valve.reservation, fixtureId(5001), valveTrace, 1000))).status).toBe(WriteStatus.Durable);
  const valveFact = createWaterValveObservation(valve); await intent(env, valve, fixtureId(5001), valveFact, 7, true);
  const opened = await observed(env, valve, valveFact, 7, 1500);
  expect((await env.writer.commit(valveEffectDraft(valve.settle(env.current(1500), waterValveBinding, opened, fixtureId(5002)), fixtureId(5002), valveTrace, 1500))).status).toBe(WriteStatus.Durable);
  const intake = preCleanIntakePumpPolicy.createReservation({ ...env.current(2000, clean_id), inventories: env.inventories(), execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id } }), intakeTrace = parallelTrace(env, intake, 8);
  expect((await env.writer.commit(intakePumpEffectDraft(intake.reservation, fixtureId(5003), intakeTrace, 2000))).status).toBe(WriteStatus.Durable);
  const intakeFact = createWaterPumpObservation(intake); await intent(env, intake, fixtureId(5003), intakeFact, 8, true);
  const filled = await observed(env, intake, intakeFact, 8, 3500);
  expect((await env.writer.commit(intakePumpEffectDraft(intake.settle(env.current(4000, clean_id), waterPumpBinding, filled, fixtureId(5004)), fixtureId(5004), intakeTrace, 4000))).status).toBe(WriteStatus.Durable);
  const waited = prepareCleanWait({ ...env.current(4500), inventories: env.inventories() }, fixtureId(5005), { operation_id: fixtureId(5006) });
  if (waited.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due clean wait required."); expect((await env.writer.commit(waited.draft)).status).toBe(WriteStatus.Durable);
  const dispense = preCleanValvePolicy.createReservation({ ...env.current(4500), execution_identity: { unit_id: fixtureId(5007), operation_id: fixtureId(5008) } }), dispenseTrace = parallelTrace(env, dispense, 9);
  expect((await env.writer.commit(valveEffectDraft(dispense.reservation, fixtureId(5009), dispenseTrace, 4500))).status).toBe(WriteStatus.Durable);
  const dispenseFact = createWaterValveObservation(dispense); await intent(env, dispense, fixtureId(5009), dispenseFact, 9, true);
  const switched = await observed(env, dispense, dispenseFact, 9, 5000);
  expect((await env.writer.commit(valveEffectDraft(dispense.settle(env.current(5000), { ...waterValveBinding, ...dispenseTrace }, switched, fixtureId(5010)), fixtureId(5010), dispenseTrace, 5000))).status).toBe(WriteStatus.Durable);
  const reservation = CleanParallelReservation.create({ ...env.current(6000), inventories: env.inventories(), execution_identity: { unit_id: binding.unit_id, operation_id: binding.operation_id } });
  const correlation = parallelTrace(env, reservation), reserve = cleanParallelEffectDraft(reservation.reservation, parallelReserveId, correlation, 6000);
  return { ...env, reservation, correlation, reserve };
}
export type CleanParallelStore = Awaited<ReturnType<typeof cleanParallelStore>>;
export async function parallelSettlement(env: CleanParallelStore, registered = true, memberRecorded = true) {
  const good = createCleanParallelFacts(env.reservation); await intent(env, env.reservation, parallelReserveId, good.group, binding.pico_request_id, registered);
  const first = await observed(env, env.reservation, good.members[0], binding.pico_request_id, 6500);
  const second = memberRecorded ? await observed(env, env.reservation, good.members[1], binding.pico_request_id, 6500) : good.members[1];
  const group = await observed(env, env.reservation, good.group, binding.pico_request_id, 6500);
  const transition = env.reservation.settle(env.current(), binding, { members: [first, second], group }, parallelSettleId);
  return cleanParallelEffectDraft(transition, parallelSettleId, env.correlation, 7000);
}
export function replayParallel(env: Store) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), parallelSegment);
  return source;
}
