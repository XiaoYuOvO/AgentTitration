import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { EffectDestinationKind, MemberEffectKind } from "../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { DropwisePostCleanContext } from "../../src/application/actions/dropwise-post-clean-context.js";
import { CleanParallelContext } from "../../src/application/tasks/clean-parallel-context.js";
import { createCleanParallelReservation } from "../../src/application/tasks/clean-parallel-reservation.js";
import { CleanParallelReservation } from "../../src/application/tasks/clean-parallel-transition.js";
import { DropwisePostCleanParallelReservation } from "../../src/application/tasks/dropwise-post-clean-parallel-transition.js";
import { adjustVolumeNl } from "../../src/domain/numeric.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { cleanParallelBinding as binding } from "../fixtures/clean-parallel-pump.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { createDropwisePostCleanParallelInput as fixture, createDropwisePostCleanParallelFacts as saved } from "../fixtures/dropwise-post-clean-parallel-pump.js";

type Input = ReturnType<typeof fixture>;
function current(reservation: DropwisePostCleanParallelReservation) {
  const [task, device, inventory] = reservation.reservation.changes;
  return { task: task.replacement, device: device.replacement, inventory: inventory.replacement, now_ms: 38000 };
}
function stock(input: Input, id = input.task.value.snapshot.bindings.water_pump) {
  const inventory = input.inventories.find(entry => entry.value.source_id === id);
  if (!inventory || inventory.value.knowledge !== PhysicalKnowledge.Known) throw new Error("Known source inventory required.");
  return { ...inventory, value: inventory.value };
}
function hash(input: Input) {
  const snapshot = input.task.value.snapshot, { content_hash: _hash, ...content } = snapshot;
  Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
}

describe("滴加后置清洗首次双泵候选", () => {
  it("真实阀成功后用独立后置参数构造单条 PAR 和三实体预留", () => {
    const input = fixture(), before = structuredClone(input), context = CleanParallelContext.createDropwisePost(input);
    const reservation = DropwisePostCleanParallelReservation.create(input), pending = current(reservation), parent = dropwiseParent(pending);
    expect(DropwisePostCleanContext.createParallel(input).progress).toEqual(dropwiseParent(input));
    expect(createCleanParallelReservation(input).reservation).toEqual(reservation.reservation);
    expect(context.before.clean.stage).toBe(CleanStage.ParallelDispense); expect(context.command).toEqual(reservation.unit.command);
    expect(input.task.value.snapshot.actions.post_clean.aspirate.delta_steps).toBe(10000);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.Parallel, params: { count: 2, members: [
      { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -10000, speed_raw: 777 } },
      { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Water, delta_steps: 7000, speed_raw: 888, valve_version: 0 } }] } });
    expect(reservation.resources).toEqual([DeviceResource.Syringe, DeviceResource.Water]); expect(reservation.reservation.changes).toHaveLength(3);
    expect(reservation.unit.member_effects.map(member => member.kind)).toEqual([MemberEffectKind.Dispense, MemberEffectKind.Transfer]);
    expect(reservation.unit.member_effects.map(member => member.destination)).toEqual([
      { kind: EffectDestinationKind.Waste, waste_id: context.before.clean.waste_id }, { kind: EffectDestinationKind.Waste, waste_id: context.before.clean.waste_id }]);
    expect(parent).toMatchObject({ stage: DropwiseStage.PostClean, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23",
      pending_unit_id: reservation.unit.unit_id, clean_progress: { stage: CleanStage.ParallelDispense, cycle_index: 0, cycle_count: 2, deadline_at: null, pending_unit_id: reservation.unit.unit_id } });
    expect(pending.task.value.inflight_unit).toEqual(reservation.unit); expect(pending.task.value.budgets).toEqual(input.task.value.budgets);
    expect(context.amount).toEqual({ numerator: "122500", denominator: "1" });
    expect(pending.inventory.value).toMatchObject({ remaining: stock(input).value.remaining, reserved: context.amount });
    expect(pending.device.value.resources.SYRINGE.position.knowledge).toBe(PhysicalKnowledge.Unknown);
    expect(pending.device.value.resources.WATER.position.knowledge).toBe(PhysicalKnowledge.Unknown);
    expect(pending.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Unknown, value: null,
      candidate: { value: { volume_nl: { numerator: "250000", denominator: "1" } } } });
    expect(input).toEqual(before);
    for (const create of [CleanParallelReservation.create, CleanParallelReservation.createPost]) expect(() => create(input)).toThrow();
    for (const create of [DropwisePostCleanContext.create, DropwisePostCleanContext.createFilled, DropwisePostCleanContext.createDispenseValve]) expect(() => create(input)).toThrow();
  });

  it.each([false, true])("同源/独立来源=%s 精确排空 250000 nl，仅扣 WATER 122500 nl 并保留有理数占用", independent => {
    const input = fixture(independent, independent), water = stock(input), clean = stock(input, input.task.value.snapshot.bindings.syringe_clean);
    Reflect.set(input.inventories.find(entry => entry.entity_id === water.entity_id)!.value, "reserved", { numerator: "7", denominator: "3" });
    const before = structuredClone(input), context = CleanParallelContext.createDropwisePost(input), reservation = DropwisePostCleanParallelReservation.create(input);
    expect(water.entity_id === clean.entity_id).toBe(!independent);
    expect(current(reservation).inventory.value.reserved).toEqual({ numerator: "367507", denominator: "3" });
    expect(context.dependencies().sources).toHaveLength(independent ? 2 : 1);
    const settled = reservation.settle(current(reservation), binding, saved(reservation), fixtureId(7951)), [task, device, inventory] = settled.changes;
    expect(task.replacement.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.PostClean, portion_index: 9,
      portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23", pending_unit_id: null,
      clean_progress: { stage: CleanStage.LiftAfter, cycle_index: 0, cycle_count: 2, deadline_at: null, pending_unit_id: null } } });
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets);
    expect(device.replacement.value.liquid_path.syringe_contents).toMatchObject({ knowledge: PhysicalKnowledge.Known,
      value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } });
    expect(device.replacement.value.resources.SYRINGE.position.value).toBe(input.device.value.resources.SYRINGE.position.value! - 10000);
    expect(device.replacement.value.resources.WATER.position.value).toBe(7000);
    for (const resource of [DeviceResource.Syringe, DeviceResource.Water] as const) {
      expect(device.replacement.value.resources[resource].stopped).toMatchObject({ knowledge: PhysicalKnowledge.Known, value: true });
      expect(device.replacement.value.resources[resource].resource_version).toBe(input.device.value.resources[resource].resource_version! + 2);
    }
    for (const field of ["last_source", "last_completed_action", "skip_basis", "invalidated_by"] as const)
      expect(device.replacement.value.liquid_path[field]).toEqual(input.device.value.liquid_path[field]);
    expect(inventory.replacement.value).toMatchObject({ remaining: adjustVolumeNl(water.value.remaining, context.amount, -1), reserved: { numerator: "7", denominator: "3" } });
    expect(inventory.replacement.version).toBe(water.version + 2);
    const dependencies = dropwiseParent({ task: task.replacement }).dependency_versions;
    expect(dependencies.sources).toHaveLength(independent ? 2 : 1);
    expect(dependencies.sources.find(entry => entry.inventory_id === water.entity_id)?.inventory_version).toBe(inventory.replacement.version);
    if (independent) expect(dependencies.sources.find(entry => entry.inventory_id === clean.entity_id)?.inventory_version).toBe(clean.version);
    expect(dependencies.resource_versions.WATER).toBe(device.replacement.value.resources.WATER.resource_version);
    expect(dependencies.resource_versions.SYRINGE).toBe(device.replacement.value.resources.SYRINGE.resource_version);
    expect(settled.input_event_ids).toEqual([saved(reservation).members[0].fact.event_id, saved(reservation).members[1].fact.event_id, saved(reservation).group.fact.event_id]);
    expect(settled.settlement_keys).toHaveLength(2); expect(input).toEqual(before);
  });

  it("不安全内容、阀、能力、行程、stock 及清洗液捕获阻止准备", () => {
    const mutations: ((input: Input) => unknown)[] = [
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "249999", denominator: "1" }),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "source_id", fixtureId(44)),
      input => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 800),
      input => Reflect.set(input.device.value.capabilities.WATER, "value", false),
      input => Reflect.set(input.device.value.capabilities.PAR_SYRINGE_WATER, "value", false),
      input => Reflect.set(input.device.value.resources.WATER.stopped, "value", false),
      input => Reflect.set(input.device.value.armed, "value", false),
      input => Reflect.set(input.device.value.resources.Z.position, "value", 0),
      input => Reflect.set(input.inventories.find(entry => entry.entity_id === stock(input).entity_id)!.value, "remaining", { numerator: "122499", denominator: "1" }),
      input => Reflect.set(input.inventories.find(entry => entry.entity_id === stock(input).entity_id)!.value, "reserved", stock(input).value.remaining),
      input => Reflect.set(dropwiseParent(input).dependency_versions.sources[0]!, "source_id", fixtureId(44)),
      input => Reflect.set(input.inventories.find(entry => entry.entity_id === stock(input).entity_id)!, "version", stock(input).version + 1),
    ];
    for (const mutate of mutations) { const input = fixture(); expect(mutate(input)).toBe(true); expect(() => DropwisePostCleanParallelReservation.create(input)).toThrow(); }
    for (const resource of [DeviceResource.Syringe, DeviceResource.Water] as const) {
      const input = fixture(); Reflect.set(input.task.value.snapshot.resource_profiles[resource], resource === DeviceResource.Syringe ? "max_delta" : "max_position", resource === DeviceResource.Syringe ? 9999 : 6999); hash(input);
      expect(() => DropwisePostCleanParallelReservation.create(input)).toThrow();
    }
  });

  it("最终份、预算、清洗子节点和固定排液参数复核", () => {
    const mutations: ((input: Input) => unknown)[] = [
      input => Reflect.set(input.task.value.budgets[0]!, "used_steps", "22"),
      input => Reflect.set(dropwiseParent(input), "portion_delivered_steps", "2"),
      input => Reflect.set(dropwiseParent(input).clean_progress!, "cycle_index", 2),
      input => Reflect.set(dropwiseParent(input).clean_progress!, "deadline_at", "1970-01-01T00:00:37.000Z"),
      input => Reflect.set(dropwiseParent(input).clean_progress!, "stage", CleanStage.DispenseValve),
      input => Reflect.set(input.task.value.snapshot.actions.post_clean.syringe_dispense, "delta_steps", -9999),
      input => Reflect.set(input.task.value.snapshot.actions.post_clean.water_dispense, "delta_steps", -7000),
    ];
    for (const mutate of mutations) { const input = fixture(); expect(mutate(input)).toBe(true); hash(input); expect(() => DropwisePostCleanParallelReservation.create(input)).toThrow(); }
  });

  it("必须有三个独立完整事实、同一绑定和一致组成员", () => {
    const reservation = DropwisePostCleanParallelReservation.create(fixture()), before = structuredClone(reservation.reservation);
    const mutations: ((facts: ReturnType<typeof saved>) => unknown)[] = [
      facts => Reflect.set(facts, "members", [facts.members[0]]),
      facts => { Reflect.set(facts.group.fact, "event_id", facts.members[0].fact.event_id); return Reflect.set(facts.group.receipt, "event_id", facts.members[0].fact.event_id); },
      facts => Reflect.set(facts.members[0].fact, "originating_service_instance_id", fixtureId(7999)),
      facts => Reflect.set(facts.members[1].fact, "observed_communication_generation", fixtureId(7999)),
      facts => Reflect.set(facts.members[1].fact, "pico_request_id", binding.pico_request_id + 1),
      facts => { const value = facts.members[0].fact.observation; if (value.kind !== ObservationKind.Member || !value.member.payload) throw new Error("Member required."); return Reflect.set(value.member.payload, "sent_steps", -9999); },
      facts => { const value = facts.members[1].fact.observation; if (value.kind !== ObservationKind.Member || !value.member.payload) throw new Error("Member required."); return Reflect.set(value.member.payload, "resource_version", reservation.unit.command.params.members[1].params.pump_version); },
      facts => {
        const value = facts.group.fact.observation;
        if (value.kind !== ObservationKind.Terminal || value.result.operation !== NativeOperation.Parallel || value.result.result_code !== TerminalCode.Ok) throw new Error("Group required.");
        const member = value.result.payload.members[1];
        if (member.operation !== NativeOperation.PumpMove || !member.payload) throw new Error("Pump member required.");
        return Reflect.set(value.result.payload, "members", [value.result.payload.members[0], { ...member, payload: { ...member.payload, board_delta: 6999 } }]);
      },
      facts => { const value = facts.group.fact.observation; if (value.kind !== ObservationKind.Terminal) throw new Error("Group required."); Reflect.set(value.result, "effect", Effect.Unknown); return Reflect.set(value.result, "result_code", TerminalCode.Unknown); },
    ];
    for (const mutate of mutations) {
      const facts = structuredClone(saved(reservation)); expect(mutate(facts)).toBe(true);
      expect(() => reservation.settle(current(reservation), binding, facts, fixtureId(7951))).toThrow(); expect(reservation.reservation).toEqual(before);
    }
    expect(() => reservation.settle(current(reservation), { ...binding, unit_id: fixtureId(7999) }, saved(reservation), fixtureId(7951))).toThrow();
  });

  it("原 task/device/inventory 任一变化拒绝旧结算", () => {
    const reservation = DropwisePostCleanParallelReservation.create(fixture());
    for (const entity of ["task", "device", "inventory"] as const) {
      const changed = structuredClone(current(reservation)); Reflect.set(changed[entity], "version", changed[entity].version + 1);
      expect(() => reservation.settle(changed, binding, saved(reservation), fixtureId(7951))).toThrow();
    }
  });
});
