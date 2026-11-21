import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { EffectDestinationKind, MemberEffectKind } from "../../../contracts/src/journal-schema.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { PumpContextErrorCode as Code } from "../../src/application/actions/pump-context-support.js";
import { DropwiseDispensePumpContext } from "../../src/application/tasks/transfer/dropwise-dispense-pump-context.js";
import { DropwiseDispensePumpReservation } from "../../src/application/tasks/transfer/dropwise-dispense-pump-transition.js";
import { dropwiseDispensePumpPolicy } from "../../src/application/tasks/primitives/pump-execution-policy.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createDropwiseDispensePumpInput as fixture } from "../fixtures/dropwise-dispense-pump.js";
import { createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";

type Input = ReturnType<typeof fixture>;
function parent(input: Input) { const value = input.task.value.progress; if (value?.action !== ActionType.Dropwise || value.completed) throw new Error("Dropwise required."); return value; }
function current(input: Input, reservation: DropwiseDispensePumpReservation) { return { ...input, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement, now_ms: 25000 }; }
describe("滴加份内实际排液泵候选", () => {
  it.each([false, true])("实际切阀后只排本份选量，同时结算两层用量并保留后续份液（已补取=%s）", completed => {
    const input = fixture(completed), before = structuredClone(input), context = DropwiseDispensePumpContext.create(input), reservation = DropwiseDispensePumpReservation.create(input), pending = current(input, reservation);
    expect(dropwiseDispensePumpPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit).toMatchObject({ command: { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -2 } },
      member_effects: [{ kind: MemberEffectKind.Dispense, requested_steps: "-2", source_id: context.before.transfer.source_id, batch_id: context.before.transfer.batch_id, destination: { kind: EffectDestinationKind.Target, tube_id: 0 } }] });
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: DropwiseStage.Dispense, pending_unit_id: reservation.unit.unit_id, portion_delivered_steps: "0", delivered_steps: "0",
      transfer_progress: { stage: TransferStage.Pump, pending_unit_id: reservation.unit.unit_id, confirmed_steps: "0" } } });
    expect(pending.task.value.budgets).toEqual(before.task.value.budgets);
    expect(pending.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Unknown, syringe_contents: { knowledge: StateCertainty.Unknown, candidate: { value: before.device.value.liquid_path.syringe_contents.value } } });
    const result = reservation.settle(pending, binding, saved(reservation), fixtureId(7301)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "2", reserved_steps: "0" }], progress: { stage: DropwiseStage.Dispense, pending_unit_id: null,
      portion_index: 0, portion_steps: "2", portion_delivered_steps: "2", delivered_steps: "2", batch_index: 0, node_index: context.before.progress.node_index + 1,
      transfer_progress: { stage: TransferStage.LiftAfter, selected_steps: "2", confirmed_steps: "2", pending_unit_id: null } } });
    expect(reservation.unit.next_progress.deadline_at).toBeNull();
    expect(task.value.progress).toMatchObject({ deadline_at: new Date(pending.now_ms + input.task.value.snapshot.actions.dropwise_interval_ms).toISOString() });
    expect(task.value.progress?.dependency_versions).toEqual(context.dependencies(device));
    expect(device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known, syringe_contents: { basis: PhysicalBasis.CommandDerived,
      value: { volume_nl: { numerator: "1051", denominator: "2" }, source_id: context.before.transfer.source_id, batch_id: context.before.transfer.batch_id } } });
    for (const field of ["valve", "last_source", "last_completed_action", "invalidated_by"] as const) expect(device.value.liquid_path[field]).toEqual(before.device.value.liquid_path[field]);
    expect(device.value.resources.SYRINGE.position.value).toBe(before.device.value.resources.SYRINGE.position.value! - 2);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("第四份已有进度时支持局部排液和恰好送满，份下标与批次保持", () => {
    for (const selected of ["1", "2"]) {
      const input = fixture(true); Object.assign(parent(input), { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 });
      Reflect.set(parent(input).transfer_progress!, "selected_steps", selected); Object.assign(input.task.value.budgets[0]!, { used_steps: "7", reserved_steps: selected });
      const reservation = DropwiseDispensePumpReservation.create(input), result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(7301)), amount = BigInt(selected);
      expect(result.changes[0].replacement.value.progress).toMatchObject({ deadline_at: selected === "2" ? new Date(25000 + input.task.value.snapshot.actions.dropwise_interval_ms).toISOString() : null });
      expect(result.changes[0].replacement.value).toMatchObject({ budgets: [{ used_steps: (7n + amount).toString(), reserved_steps: "0" }], progress: { stage: DropwiseStage.Dispense,
        portion_index: 3, portion_steps: "3", portion_delivered_steps: (1n + amount).toString(), delivered_steps: (7n + amount).toString(), batch_index: 2, transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: selected } } });
    }
  });
  it("最后一份成功不建立额外间隔", () => {
    const input = fixture(); Object.assign(parent(input), { portion_index: 9, portion_steps: "3", portion_delivered_steps: "0", delivered_steps: "20", deadline_at: new Date(input.now_ms).toISOString() });
    Reflect.set(parent(input).transfer_progress!, "selected_steps", "3"); Object.assign(input.task.value.budgets[0]!, { used_steps: "20", reserved_steps: "3" });
    const reservation = DropwiseDispensePumpReservation.create(input), result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(7301));
    expect(result.changes[0].replacement.value.progress).toMatchObject({ portion_delivered_steps: "3", delivered_steps: "23", deadline_at: null });
  });
  it("等价有理数保留不足一脉冲余液，相反资源方向使用正位移", () => {
    const input = fixture(); Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "202", denominator: "4" });
    Reflect.set(input.task.value.snapshot.resource_profiles.SYRINGE, "direction", AxisDirection.Negative);
    const { content_hash: _hash, ...content } = input.task.value.snapshot; Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
    const reservation = DropwiseDispensePumpReservation.create(input); expect(reservation.unit.command.params.delta_steps).toBe(2);
    expect(reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(7301)).changes[1].replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "1", denominator: "2" });
  });
  it("位置、停止、阀输出、内容或依赖不足拒绝预留", () => {
    for (const mutate of [(input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 999), (input: Input) => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 800), (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "49", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "batch_id", fixtureId(9999)), (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "5000001", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", null), (input: Input) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)]) {
      const input = fixture(); mutate(input); expect(() => dropwiseDispensePumpPolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    }
  });
  it("份量、预算与错误父子阶段使用InvalidState", () => {
    for (const mutate of [(input: Input) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"), (input: Input) => Reflect.set(parent(input), "portion_delivered_steps", "1"),
      (input: Input) => Reflect.set(parent(input), "stage", DropwiseStage.Target), (input: Input) => Reflect.set(parent(input).transfer_progress!, "stage", TransferStage.Valve)]) {
      const input = fixture(); mutate(input); expect(() => DropwiseDispensePumpReservation.create(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    }
  });
  it("部分脉冲、旧版本和UNKNOWN不计用量", () => {
    const input = fixture(), reservation = DropwiseDispensePumpReservation.create(input), pending = current(input, reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove || observation.result.result_code !== TerminalCode.Ok) throw new Error("Pump terminal required.");
    const terminal = observation.result;
    for (const payload of [{ ...terminal.payload, sent_steps: -1 }, { ...terminal.payload, resource_version: reservation.unit.command.params.pump_version }])
      expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, payload } } } }, fixtureId(7302))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, result_code: TerminalCode.Unknown } } } }, fixtureId(7302))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(pending.task.value.budgets).toEqual(input.task.value.budgets);
  });
  it("捕获隔离且变化的两实体不能结算", () => {
    const input = fixture(), reservation = DropwiseDispensePumpReservation.create(input), pending = current(input, reservation), before = structuredClone(reservation.unit);
    Reflect.set(parent(input), "portion_steps", "999"); Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }); expect(reservation.unit).toEqual(before);
    for (const changed of [{ ...pending, task: { ...pending.task, version: pending.task.version + 1 } }, { ...pending, device: { ...pending.device, version: pending.device.version + 1 } }])
      expect(() => reservation.settle(changed, binding, saved(reservation), fixtureId(7303))).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
  });
});
