import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { MemberEffectKind } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { CleanParallelReservation } from "../../src/application/tasks/cleaning/clean-parallel-transition.js";
import type { SyringeIntakeCurrent } from "../../src/application/tasks/primitives/water-syringe-motion.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createCleanIntakePumpContext } from "../fixtures/clean-intake-pump.js";
import { createCleanParallelContext as fixture, createCleanParallelFacts as saved, cleanParallelBinding as binding } from "../fixtures/clean-parallel-pump.js";

function current(reservation: CleanParallelReservation): SyringeIntakeCurrent {
  const changes = reservation.reservation.changes;
  return { task: changes[0].replacement, device: changes[1].replacement, inventory: changes[2].replacement, now_ms: 7000 };
}
function settle(reservation: CleanParallelReservation) { return reservation.settle(current(reservation), binding, saved(reservation), fixtureId(4840)); }
function stock(input: ReturnType<typeof fixture>) {
  const found = input.inventories.find(value => value.value.source_id === input.task.value.snapshot.bindings.water_pump);
  if (!found) throw new Error("WATER stock required."); return found;
}
function hash(input: ReturnType<typeof fixture>) {
  const snapshot = input.task.value.snapshot, { content_hash: _hash, ...content } = snapshot;
  Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
}
describe("前置清洗双泵候选", () => {
  it("串联实际取液、期限等待和排液阀，固定同板 PAR 并仅占用 WATER 库存", () => {
    const input = fixture(), before = structuredClone(input), reservation = CleanParallelReservation.create(input), changes = reservation.reservation.changes;
    expect(input.task.value.progress).toMatchObject({ total_steps: "100", clean_progress: { stage: CleanStage.ParallelDispense } });
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.Parallel, params: { count: 2, members: [
      { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -200000, speed_raw: 1080 } },
      { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Water, delta_steps: 100000, speed_raw: 1080, valve_version: 0 } }] } });
    expect(reservation.resources).toEqual([DeviceResource.Syringe, DeviceResource.Water]);
    expect(reservation.unit.member_effects.map(value => value.kind)).toEqual([MemberEffectKind.Dispense, MemberEffectKind.Transfer]);
    expect(changes[0].replacement.value).toMatchObject({ inflight_unit: reservation.unit, progress: { pending_unit_id: reservation.unit.unit_id,
      clean_progress: { stage: CleanStage.ParallelDispense, pending_unit_id: reservation.unit.unit_id } } });
    expect(changes[1].replacement.value.resources.SYRINGE.position).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: 200000 } });
    expect(changes[1].replacement.value.resources.WATER.position).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: { value: 0 } });
    expect(changes[1].replacement.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
    expect(changes[2].replacement.value).toMatchObject({ remaining: { numerator: "95000000", denominator: "1" }, reserved: { numerator: "1750000", denominator: "1" } });
    expect(reservation.unit.dependency_versions.sources).toHaveLength(1);
    expect(changes.map(value => value.replacement.version)).toEqual(changes.map(value => value.expected_version + 1));
    expect(changes[0].replacement.value.budgets).toEqual(input.task.value.budgets); expect(input).toEqual(before);
    expect(Object.isFrozen(changes[1].replacement.value.resources.WATER)).toBe(true);
  });
  it("两个成员与组完整成功后清空针筒，共用来源合计只扣 6.75 ml 并进入抬针", () => {
    const input = structuredClone(fixture());
    Reflect.set(input.device.value.resources.SYRINGE.board_position, "value", 777777); Reflect.set(input.device.value.resources.WATER.board_position, "value", 333333);
    const reservation = CleanParallelReservation.create(input), result = settle(reservation), [task, device, inventory] = result.changes;
    expect(input.device.value.resources.SYRINGE.resource_version).toBe(4); expect(input.device.value.resources.WATER.resource_version).toBe(2);
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { delivered_steps: "0", batch_steps: "0", pending_unit_id: null,
      clean_progress: { stage: CleanStage.LiftAfter, pending_unit_id: null, cycle_index: 0, deadline_at: null } } });
    const state_version = device.replacement.value.device_state_version;
    expect(device.replacement.value.resources).toMatchObject({
      SYRINGE: { resource_version: 6, position: { value: 0, evidence_ids: [fixtureId(4820)], device_state_version: state_version },
        board_position: { value: 577777, evidence_ids: [fixtureId(4820)], device_state_version: state_version },
        stopped: { value: true, evidence_ids: [fixtureId(4820)], device_state_version: state_version } },
      WATER: { resource_version: 4, position: { value: 100000, evidence_ids: [fixtureId(4821)], device_state_version: state_version },
        board_position: { value: 433333, evidence_ids: [fixtureId(4821)], device_state_version: state_version },
        stopped: { value: true, evidence_ids: [fixtureId(4821)], device_state_version: state_version } },
    });
    expect(device.replacement.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known,
      value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } });
    expect(device.replacement.value.liquid_path.last_source).toEqual(input.device.value.liquid_path.last_source);
    expect(device.replacement.value.liquid_path.last_completed_action).toEqual(input.device.value.liquid_path.last_completed_action);
    expect(inventory.replacement.value).toMatchObject({ remaining: { numerator: "93250000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
    expect(task.replacement.value.progress?.dependency_versions).toMatchObject({ resource_versions: { WATER: device.replacement.value.resources.WATER.resource_version },
      sources: [{ inventory_id: inventory.entity_id, inventory_version: inventory.replacement.version }] });
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets); expect(result.input_event_ids).toEqual([fixtureId(4820), fixtureId(4821), fixtureId(4822)]);
    expect(result.settlement_keys).toEqual([`${reservation.unit.operation_id}/0/settle`, `${reservation.unit.operation_id}/1/settle`]); expect(Object.isFrozen(result.changes)).toBe(true);
  });
  it("独立 WATER 来源只结算该来源并保留清洗来源依赖", () => {
    const seed = structuredClone(createCleanIntakePumpContext()); Reflect.set(seed.task.value.snapshot.bindings, "water_pump", fixtureId(44)); hash(seed);
    const input = fixture(seed), clean = input.inventories.find(value => value.value.source_id === fixtureId(43)), reservation = CleanParallelReservation.create(input), result = settle(reservation);
    expect(result.changes[2].replacement.value).toMatchObject({ source_id: fixtureId(44), remaining: { numerator: "98250000", denominator: "1" } });
    expect(reservation.unit.member_effects.map(value => value.source_id)).toEqual([fixtureId(43), fixtureId(44)]);
    expect(result.changes[0].replacement.value.progress?.dependency_versions.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ source_id: fixtureId(43), inventory_version: clean?.version }),
      expect.objectContaining({ source_id: fixtureId(44), inventory_version: result.changes[2].replacement.version })]));
    expect(clean?.value.remaining).toEqual({ numerator: "95000000", denominator: "1" });
  });
  it("分数库存和其他占用保持精确原值", () => {
    const input = structuredClone(fixture()), inventory = stock(input);
    Reflect.set(inventory.value, "remaining", { numerator: "5250001", denominator: "3" }); Reflect.set(inventory.value, "reserved", { numerator: "1", denominator: "3" });
    const reservation = CleanParallelReservation.create(input), result = settle(reservation);
    expect(reservation.reservation.changes[2].replacement.value.reserved).toEqual({ numerator: "5250001", denominator: "3" });
    expect(result.changes[2].replacement.value).toMatchObject({ remaining: { numerator: "1", denominator: "3" }, reserved: { numerator: "1", denominator: "3" } });
  });
  it.each([AxisDirection.Positive, AxisDirection.Negative])("两资源方向 %s 保持固定名义用量和空位", direction => {
    const seed = structuredClone(createCleanIntakePumpContext()), profiles = seed.task.value.snapshot.resource_profiles;
    for (const pump of [DeviceResource.Syringe, DeviceResource.Water] as const) {
      Reflect.set(profiles[pump], "direction", direction); Reflect.set(profiles[pump], "min_position", -200000);
    }
    hash(seed); const reservation = CleanParallelReservation.create(fixture(seed)), result = settle(reservation);
    expect(reservation.unit.command.params.members.map(value => value.params.delta_steps)).toEqual([-200000 * direction, 100000 * direction]);
    expect(result.changes[1].replacement.value.resources.SYRINGE.position.value).toBe(0);
    expect(result.changes[1].replacement.value.resources.WATER.position.value).toBe(100000 * direction);
    expect(result.changes[2].replacement.value.remaining).toEqual({ numerator: "93250000", denominator: "1" });
  });
  it("能力、参考、废液位置、排液阀、旧依赖、内容和库存前提逐项复核", () => {
    const edits = [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.capabilities.PAR_SYRINGE_WATER, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.capabilities.WATER, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.WATER.reference, "knowledge", StateCertainty.Unknown),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.WATER.stopped, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.Z.position, "value", 0),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", input.task.value.snapshot.actions.pre_clean.intake_us),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", 999),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "5000001", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(stock(input).value, "remaining", { numerator: "1749999", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(stock(input).value, "batch_id", fixtureId(4899))];
    for (const [index, edit] of edits.entries()) { const input = structuredClone(fixture()); edit(input); expect(() => CleanParallelReservation.create(input), `Precondition ${index}`).toThrow(); }
  });
  it("成员缺失、下标及计数不符、组未知和失配回执均保持原预留", () => {
    const reservation = CleanParallelReservation.create(fixture()), before = structuredClone(reservation.reservation);
    const edits = [(facts: ReturnType<typeof saved>) => Reflect.set(facts, "members", [facts.members[0]]),
      (facts: ReturnType<typeof saved>) => Reflect.set(facts, "members", [facts.members[1], facts.members[0]]),
      (facts: ReturnType<typeof saved>) => { const value = facts.members[0].fact.observation; if (value.kind === ObservationKind.Member && value.member.payload) Reflect.set(value.member.payload, "sent_steps", -199999); },
      (facts: ReturnType<typeof saved>) => { const value = facts.group.fact.observation; if (value.kind === ObservationKind.Terminal) { Reflect.set(value.result, "result_code", TerminalCode.Unknown); Reflect.set(value.result, "effect", Effect.Unknown); } },
      (facts: ReturnType<typeof saved>) => Reflect.set(facts.group.fact, "operation_id", fixtureId(4899)),
      (facts: ReturnType<typeof saved>) => Reflect.set(facts.members[1].fact, "observed_communication_generation", fixtureId(4899)),
      (facts: ReturnType<typeof saved>) => Reflect.set(facts.members[1].receipt, "storage_epoch", 2)];
    for (const edit of edits) { const facts = structuredClone(saved(reservation)); edit(facts);
      expect(() => reservation.settle(current(reservation), binding, facts, fixtureId(4840))).toThrow(); expect(reservation.reservation).toEqual(before); }
  });
  it("组内成员与独立成员必须相同，事件身份必须不同", () => {
    const reservation = CleanParallelReservation.create(fixture()), facts = structuredClone(saved(reservation)), group = facts.group.fact.observation;
    if (group.kind !== ObservationKind.Terminal || group.result.operation !== NativeOperation.Parallel || group.result.result_code !== TerminalCode.Ok) throw new Error("PAR success required.");
    Reflect.set(group.result.payload, "members", [{ ...group.result.payload.members[0], reason: "MISMATCH" }, group.result.payload.members[1]]);
    expect(() => reservation.settle(current(reservation), binding, facts, fixtureId(4840))).toThrow();
    const duplicate = structuredClone(saved(reservation)); Reflect.set(duplicate.members[1].fact, "event_id", duplicate.members[0].fact.event_id);
    Reflect.set(duplicate.members[1].receipt, "event_id", duplicate.members[0].receipt.event_id);
    expect(() => reservation.settle(current(reservation), binding, duplicate, fixtureId(4840))).toThrow();
  });
  it("三实体任一变化拒绝旧结算", () => {
    const reservation = CleanParallelReservation.create(fixture());
    for (const entity of ["task", "device", "inventory"] as const) {
      const altered = structuredClone(current(reservation)); Reflect.set(altered[entity], "version", altered[entity].version + 1);
      expect(() => reservation.settle(altered, binding, saved(reservation), fixtureId(4840))).toThrow();
    }
  });
});
