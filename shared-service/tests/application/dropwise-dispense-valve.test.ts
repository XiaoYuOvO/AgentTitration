import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { DropwiseDispenseValveContext } from "../../src/application/actions/dropwise-dispense-valve-context.js";
import { ValveContextErrorCode as Code } from "../../src/application/actions/valve-context-support.js";
import { DropwiseDispenseValveReservation } from "../../src/application/tasks/transfer/dropwise-dispense-valve-transition.js";
import { dropwiseDispenseValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createDropwiseDispenseValveInput as fixture } from "../fixtures/dropwise-dispense-valve.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

type Input = ReturnType<typeof fixture>;
function current(input: Input, reservation: DropwiseDispenseValveReservation) { return { ...input, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement }; }
function parent(input: Input) { const progress = input.task.value.progress; if (progress?.action !== ActionType.Dropwise || progress.completed) throw new Error("Dropwise required."); return progress; }
function configured(input: Input, configuration: Input["task"]["value"]["snapshot"]["actions"]["transfer_valve"]): Input {
  const { content_hash: _hash, ...snapshot } = input.task.value.snapshot, actions = { ...snapshot.actions };
  if (configuration === undefined) delete actions.transfer_valve; else actions.transfer_valve = configuration;
  const content = { ...snapshot, actions }; return { ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
}
describe("滴加目标排液阀候选", () => {
  it.each([false, true])("切固定排液输出后交接Dispense/pump，保留余液和份内预算（已补取=%s）", completed => {
    const input = configured(fixture(completed), { intake_us: 800, dispense_us: 1600, settle_ms: 650 }), before = structuredClone(input), context = DropwiseDispenseValveContext.create(input);
    const reservation = DropwiseDispenseValveReservation.create(input), pending = current(input, reservation);
    expect(dropwiseDispenseValvePolicy.createReservation(input).reservation).toEqual(reservation.reservation);
    expect(reservation.unit).toMatchObject({ command: { operation: NativeOperation.Valve, params: { pulse_width_us: 1600, settle_ms: 650 } }, next_progress: { stage: DropwiseStage.Dispense, transfer_progress: { stage: TransferStage.Pump } } });
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: DropwiseStage.Target, pending_unit_id: reservation.unit.unit_id, transfer_progress: { stage: TransferStage.Valve, pending_unit_id: reservation.unit.unit_id } } });
    expect(pending.device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown); expect(pending.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
    const result = reservation.settle(pending, binding, saved(reservation), fixtureId(7101)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.Dispense, node_index: context.target.progress.node_index + 1, pending_unit_id: null,
      portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", batch_index: 0, transfer_progress: { stage: TransferStage.Pump, selected_steps: "2", confirmed_steps: "0", pending_unit_id: null } } });
    expect(task.value.progress?.dependency_versions).toEqual(context.dependencies(device)); expect(task.value.budgets).toEqual(before.task.value.budgets);
    expect(device.value.resources).toEqual(before.device.value.resources); expect(device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("第四份中途进度与批次、已用预算和预留量保持原值", () => {
    const input = fixture(true); Object.assign(parent(input), { portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 }); Reflect.set(input.task.value.budgets[0]!, "used_steps", "7");
    const reservation = DropwiseDispenseValveReservation.create(input), task = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(7101)).changes[0].replacement;
    expect(task.value.progress).toMatchObject({ stage: DropwiseStage.Dispense, portion_index: 3, portion_steps: "3", portion_delivered_steps: "1", delivered_steps: "7", batch_index: 2 }); expect(task.value.budgets).toEqual(input.task.value.budgets);
  });
  it("位置、停止、内容不足和依赖不符拒绝预留", () => {
    for (const edit of [(input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 999), (input: Input) => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "49", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)]) {
      const input = fixture(); edit(input); expect(() => dropwiseDispenseValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    }
  });
  it("缺失或相同配置、预算或错误阶段拒绝切阀", () => {
    for (const input of [configured(fixture(), undefined), configured(fixture(), { intake_us: 500, dispense_us: 500, settle_ms: 0 })]) expect(() => dropwiseDispenseValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    for (const budget of [false, true]) { const input = fixture(); if (budget) Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"); else Reflect.set(parent(input).transfer_progress!, "stage", TransferStage.Lower);
      expect(() => dropwiseDispenseValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState })); }
  });
  it("错误输出、旧版本、非负不足稳定时长与UNKNOWN不能结算", () => {
    const input = fixture(), reservation = DropwiseDispenseValveReservation.create(input), pending = current(input, reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || observation.result.result_code !== TerminalCode.Ok) throw new Error("Valve terminal required.");
    const terminal = observation.result;
    for (const payload of [{ ...terminal.payload, applied_us: reservation.unit.command.params.pulse_width_us + 1 }, { ...terminal.payload, valve_version: reservation.unit.command.params.valve_version },
      { ...terminal.payload, settle_elapsed_ms: reservation.unit.command.params.settle_ms - 1 }]) expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, payload } } } }, fixtureId(7102))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, result_code: TerminalCode.Unknown } } } }, fixtureId(7102))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(pending.task).toEqual(reservation.reservation.changes[0].replacement);
  });
  it("输入修改不改变捕获，当前两实体变化阻止结算", () => {
    const input = fixture(true), reservation = DropwiseDispenseValveReservation.create(input), pending = current(input, reservation), before = structuredClone(reservation.unit);
    Reflect.set(parent(input).dependency_versions.sources[0]!, "inventory_version", 99); expect(reservation.unit).toEqual(before);
    for (const changed of [{ ...pending, task: { ...pending.task, version: pending.task.version + 1 } }, { ...pending, device: { ...pending.device, version: pending.device.version + 1 } }])
      expect(() => reservation.settle(changed, binding, saved(reservation), fixtureId(7103))).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
  });
});
