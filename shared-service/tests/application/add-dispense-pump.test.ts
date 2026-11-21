import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { EffectDestinationKind, MemberEffectKind } from "../../../contracts/src/journal-schema.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import { AddDispensePumpReservation } from "../../src/application/tasks/transfer/add-dispense-pump-transition.js";
import { AddDispensePumpContext } from "../../src/application/tasks/transfer/add-dispense-pump-context.js";
import { addDispensePumpPolicy } from "../../src/application/tasks/primitives/pump-execution-policy.js";
import { PumpContextErrorCode as Code } from "../../src/application/actions/pump-context-support.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createAddDispensePumpContext as fixture } from "../fixtures/add-dispense-pump.js";
import { createWaterPumpObservation as saved, waterPumpBinding as binding } from "../fixtures/water-pump.js";

type Input = ReturnType<typeof fixture>;
function parent(input: Input) { const value = input.task.value.progress; if (value?.action !== ActionType.Add || value.completed) throw new Error("Add required."); return value; }
function current(input: Input, reservation: AddDispensePumpReservation) { return { ...input, task: reservation.reservation.changes[0].replacement,
  device: reservation.reservation.changes[1].replacement, now_ms: 25000 }; }
describe("添加首次目标排液泵候选", () => {
  it("预留保持药品候选和预算，完整成功确认目标用量并排空本批", () => {
    const input = fixture(), before = structuredClone(input), reservation = AddDispensePumpReservation.create(input), context = AddDispensePumpContext.create(input), pending = current(input, reservation);
    expect(addDispensePumpPolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit.command).toMatchObject({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -100, speed_raw: 500 } });
    expect(reservation.unit.member_effects).toMatchObject([{ kind: MemberEffectKind.Dispense, requested_steps: "-100", source_id: context.before.transfer.source_id,
      batch_id: context.before.transfer.batch_id, destination: { kind: EffectDestinationKind.Target, tube_id: context.before.target_tube } }]);
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: AddStage.Dispense, delivered_steps: "0", pending_unit_id: reservation.unit.unit_id,
      transfer_progress: { stage: TransferStage.Pump, confirmed_steps: "0", pending_unit_id: reservation.unit.unit_id } } });
    expect(pending.task.value.budgets).toEqual(input.task.value.budgets);
    expect(pending.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Unknown,
      syringe_contents: { knowledge: StateCertainty.Unknown, candidate: { value: input.device.value.liquid_path.syringe_contents.value } } });
    const result = reservation.settle(pending, binding, saved(reservation), fixtureId(7201)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: "100", reserved_steps: "0" }], progress: { stage: AddStage.Dispense, completed: false,
      delivered_steps: "100", node_index: context.before.progress.node_index + 1, pending_unit_id: null,
      transfer_progress: { stage: TransferStage.LiftAfter, confirmed_steps: "100", pending_unit_id: null } } });
    expect(task.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device, before.task.value.progress!.dependency_versions.sources));
    expect(device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known,
      syringe_contents: { basis: PhysicalBasis.CommandDerived, value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: context.before.transfer.source_id, batch_id: context.before.transfer.batch_id } } });
    expect(device.value.liquid_path.valve).toEqual(before.device.value.liquid_path.valve); expect(device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source);
    expect(device.value.liquid_path.last_completed_action).toEqual(before.device.value.liquid_path.last_completed_action); expect(device.value.liquid_path.invalidated_by).toEqual(before.device.value.liquid_path.invalidated_by);
    expect(device.value.resources.SYRINGE.stopped).toMatchObject({ knowledge: StateCertainty.Known, value: true });
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("目标、阀输出、药品内容和设备依赖不足时拒绝预留", () => {
    for (const mutate of [(input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 999),
      (input: Input) => Reflect.set(input.device.value.liquid_path.valve.output_us, "value", 800),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.resources.SYRINGE, "resource_version", null),
      (input: Input) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true);
      expect(() => addDispensePumpPolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    }
  });
  it("预算与父子阶段失配时使用 invalid_state", () => {
    for (const mutate of [(input: Input) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"),
      (input: Input) => Reflect.set(input.task.value.progress!, "stage", AddStage.Target),
      (input: Input) => Reflect.set(parent(input).transfer_progress!, "stage", TransferStage.Valve)]) {
      const input = structuredClone(fixture()); expect(mutate(input)).toBe(true);
      expect(() => AddDispensePumpReservation.create(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    }
  });
  it("等价有理数内容精确排空，反向标定使用相反命令符号", () => {
    const input = structuredClone(fixture()), contents = input.device.value.liquid_path.syringe_contents.value;
    if (!contents) throw new Error("Known contents required.");
    Reflect.set(contents, "volume_nl", { numerator: (BigInt(contents.volume_nl.numerator) * 2n).toString(), denominator: (BigInt(contents.volume_nl.denominator) * 2n).toString() });
    const reservation = AddDispensePumpReservation.create(input);
    expect(reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(7202)).changes[1].replacement.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
    Reflect.set(input.task.value.snapshot.resource_profiles.SYRINGE, "direction", AxisDirection.Negative);
    const { content_hash: _hash, ...content } = input.task.value.snapshot;
    Reflect.set(input.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
    expect(AddDispensePumpReservation.create(input).unit.command.params.delta_steps).toBe(100);
  });
  it("未完成全部脉冲、旧版本及 UNKNOWN 事实拒绝结算", () => {
    const input = fixture(), reservation = AddDispensePumpReservation.create(input), pending = current(input, reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove || observation.result.result_code !== TerminalCode.Ok) throw new Error("Pump terminal required.");
    const terminal = observation.result, sent = terminal.payload.sent_steps; if (sent === null) throw new Error("Known executed steps required.");
    for (const payload of [{ ...terminal.payload, sent_steps: sent + 1 }, { ...terminal.payload, resource_version: reservation.unit.command.params.pump_version }])
      expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, payload } } } }, fixtureId(7203))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, result_code: TerminalCode.Unknown } } } }, fixtureId(7203))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(reservation.reservation.changes[0].replacement).toEqual(pending.task);
  });
  it("输入副本修改不能改变候选，变化的两实体不能结算", () => {
    const input = structuredClone(fixture()), reservation = AddDispensePumpReservation.create(input), pending = current(input, reservation), before = structuredClone(reservation.unit);
    expect(Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1")).toBe(true); expect(input.task.value.budgets[0]!.reserved_steps).toBe("1"); expect(reservation.unit).toEqual(before);
    expect(() => reservation.settle({ ...pending, device: { ...pending.device, version: pending.device.version + 1 } }, binding, saved(reservation), fixtureId(7204))).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
  });
});
