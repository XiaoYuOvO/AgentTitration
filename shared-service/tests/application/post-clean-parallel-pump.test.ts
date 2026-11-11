import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { MemberEffectKind } from "../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { CleanParallelReservation } from "../../src/application/tasks/clean-parallel-transition.js";
import { createCleanParallelReservation } from "../../src/application/tasks/clean-parallel-reservation.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createCleanParallelFacts as saved, cleanParallelBinding as binding } from "../fixtures/clean-parallel-pump.js";
import { createPostCleanParallelContext as fixture } from "../fixtures/post-clean-parallel-pump.js";

function current(reservation: CleanParallelReservation) { const [task, device, inventory] = reservation.reservation.changes;
  return { task: task.replacement, device: device.replacement, inventory: inventory.replacement, now_ms: 37000 }; }
function stock(input: ReturnType<typeof fixture>, id = input.task.value.snapshot.bindings.water_pump) {
  const inventory = input.inventories.find(value => value.value.source_id === id); if (!inventory) throw new Error("Source inventory required."); return inventory;
}
function hash(input: ReturnType<typeof fixture>) { const snapshot = input.task.value.snapshot, { content_hash: _hash, ...content } = snapshot;
  Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex")); }
describe("添加后置清洗首次双泵候选", () => {
  it("独立后置配置创建同板 PAR，仅占用 WATER 新增量", () => {
    const input = fixture(), before = structuredClone(input), reservation = CleanParallelReservation.createPost(input), changes = reservation.reservation.changes;
    expect(createCleanParallelReservation(input).reservation).toEqual(reservation.reservation); expect(() => CleanParallelReservation.create(input)).toThrow();
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.Parallel, params: { count: 2, members: [
      { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -10000, speed_raw: 777 } },
      { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Water, delta_steps: 7000, speed_raw: 888, valve_version: 0 } }] } });
    expect(reservation.unit.member_effects.map(value => value.kind)).toEqual([MemberEffectKind.Dispense, MemberEffectKind.Transfer]);
    expect(changes[0].replacement.value).toMatchObject({ inflight_unit: reservation.unit, progress: { delivered_steps: "100", pending_unit_id: reservation.unit.unit_id,
      clean_progress: { stage: CleanStage.ParallelDispense, pending_unit_id: reservation.unit.unit_id } } });
    expect(changes[2].replacement.value.reserved).toEqual({ numerator: "122500", denominator: "1" });
    expect(changes[2].replacement.value.remaining).toEqual(stock(input).value.remaining); expect(changes[0].replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(changes[1].replacement.value.liquid_path.syringe_contents.knowledge).toBe(PhysicalKnowledge.Unknown);
    expect(changes[1].replacement.value.resources.WATER.position.knowledge).toBe(PhysicalKnowledge.Unknown); expect(input).toEqual(before);
  });
  it.each([false, true])("共用或独立来源 %s 只结算 WATER，成功排空并保留已送量和预算", independent => {
    const input = fixture(independent), clean = stock(input, input.task.value.snapshot.bindings.syringe_clean), reservation = CleanParallelReservation.createPost(input);
    expect(input.task.value.snapshot.bindings.water_pump === input.task.value.snapshot.bindings.syringe_clean).toBe(!independent);
    expect(stock(input).value.remaining).toEqual({ numerator: independent ? "98250000" : "94750000", denominator: "1" });
    const result = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(7910)), [task, device, inventory] = result.changes;
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { delivered_steps: "100", pending_unit_id: null,
      clean_progress: { stage: CleanStage.LiftAfter, deadline_at: null, pending_unit_id: null } } });
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(device.replacement.value.liquid_path.syringe_contents.value).toEqual({ volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null });
    expect(device.replacement.value.resources.SYRINGE.position.value).toBe(0); expect(device.replacement.value.resources.WATER.position.value).toBe(7000);
    expect(device.replacement.value.liquid_path.last_source).toEqual(input.device.value.liquid_path.last_source);
    expect(device.replacement.value.liquid_path.last_completed_action).toEqual(input.device.value.liquid_path.last_completed_action);
    expect(inventory.replacement.value).toMatchObject({ remaining: { numerator: independent ? "98127500" : "94627500", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
    expect(task.replacement.value.progress?.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
    expect(task.replacement.value.progress?.dependency_versions.resource_versions.WATER).toBe(device.replacement.value.resources.WATER.resource_version);
    if (independent) expect(clean.value.remaining).toEqual({ numerator: "94750000", denominator: "1" });
    expect(result.input_event_ids).toHaveLength(3); expect(result.settlement_keys).toHaveLength(2);
  });
  it("错误内容、阀、WATER 能力、库存及不等量针筒排液均拒绝", () => {
    for (const mutate of [(input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.capabilities.WATER, "value", false),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 800),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(stock(input).value, "remaining", { numerator: "122499", denominator: "1" }),
      (input: ReturnType<typeof fixture>) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "99")]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true); expect(() => CleanParallelReservation.createPost(input)).toThrow();
    }
    const unequal = structuredClone(fixture()); Reflect.set(unequal.task.value.snapshot.actions.post_clean.syringe_dispense, "delta_steps", -9999); hash(unequal);
    expect(() => CleanParallelReservation.createPost(unequal)).toThrow();
  });
  it("缺少成员、计数不符或组 UNKNOWN 拒绝成功结算", () => {
    const reservation = CleanParallelReservation.createPost(fixture()), before = structuredClone(reservation.reservation);
    for (const mutate of [(facts: ReturnType<typeof saved>) => Reflect.set(facts, "members", [facts.members[0]]),
      (facts: ReturnType<typeof saved>) => { const value = facts.members[0].fact.observation; if (value.kind !== ObservationKind.Member || !value.member.payload) throw new Error("Member required."); return Reflect.set(value.member.payload, "sent_steps", -9999); },
      (facts: ReturnType<typeof saved>) => { const value = facts.group.fact.observation; if (value.kind !== ObservationKind.Terminal) throw new Error("Group required.");
        Reflect.set(value.result, "effect", Effect.Unknown); return Reflect.set(value.result, "result_code", TerminalCode.Unknown); }]) {
      const facts = structuredClone(saved(reservation)); expect(mutate(facts)).toBe(true);
      expect(() => reservation.settle(current(reservation), binding, facts, fixtureId(7910))).toThrow(); expect(reservation.reservation).toEqual(before);
    }
  });
  it("原三实体任一变化拒绝旧结算", () => {
    const reservation = CleanParallelReservation.createPost(fixture());
    for (const entity of ["task", "device", "inventory"] as const) { const changed = structuredClone(current(reservation)); Reflect.set(changed[entity], "version", changed[entity].version + 1);
      expect(() => reservation.settle(changed, binding, saved(reservation), fixtureId(7910))).toThrow(); }
  });
});
