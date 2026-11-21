import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { LiquidPathEffect, MemberEffectKind } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { AddIntakeValveContext } from "../../src/application/actions/add-intake-valve-context.js";
import { ValveContextErrorCode as Code } from "../../src/application/actions/valve-context-support.js";
import { AddIntakeValveReservation } from "../../src/application/tasks/transfer/add-intake-valve-transition.js";
import { addIntakeValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createAddIntakeValveContext as fixture } from "../fixtures/add-intake-valve.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

type Input = ReturnType<typeof fixture>;
function current(input: Input, reservation: AddIntakeValveReservation) { return { ...input, task: reservation.reservation.changes[0].replacement,
  device: reservation.reservation.changes[1].replacement, now_ms: 13000 }; }
function configured(input: Input, configuration: Input["task"]["value"]["snapshot"]["actions"]["transfer_valve"]): Input {
  const { content_hash: _hash, ...snapshot } = input.task.value.snapshot, actions = { ...snapshot.actions };
  if (configuration === undefined) delete actions.transfer_valve; else actions.transfer_valve = configuration;
  const content = { ...snapshot, actions };
  return { ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
}
describe("添加首次来源取液阀候选", () => {
  it("使用取排液阀配置构造两级预留，完整成功后进入 Aspirate/pump", () => {
    const input = configured(fixture(), { intake_us: 800, dispense_us: 1600, settle_ms: 650 }), before = structuredClone(input);
    const reservation = AddIntakeValveReservation.create(input), pending = current(input, reservation), context = AddIntakeValveContext.create(input);
    expect(reservation.unit).toMatchObject({ node_id: fixtureId(6300), command: { operation: NativeOperation.Valve, params: { pulse_width_us: 800, settle_ms: 650 } },
      next_progress: { stage: AddStage.Aspirate, transfer_progress: { stage: TransferStage.Pump } }, member_effects: [{ kind: MemberEffectKind.Valve, liquid_path_effect: LiquidPathEffect.Update }] });
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: AddStage.Source, pending_unit_id: reservation.unit.unit_id,
      transfer_progress: { stage: TransferStage.Valve, pending_unit_id: reservation.unit.unit_id } } });
    expect(pending.device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
    expect(pending.device.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    const result = reservation.settle(pending, binding, saved(reservation), fixtureId(6600)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(task.value).toMatchObject({ inflight_unit: null, progress: { stage: AddStage.Aspirate, node_index: context.source.progress.node_index + 1,
      pending_unit_id: null, batch_steps: "100", delivered_steps: "0", transfer_progress: { stage: TransferStage.Pump, pending_unit_id: null, selected_steps: "100", confirmed_steps: "0" } } });
    expect(task.value.progress?.dependency_versions).toEqual(context.dependencies(device)); expect(task.value.progress?.dependency_versions.sources).toEqual(context.source.progress.dependency_versions.sources);
    expect(task.value.budgets).toEqual(before.task.value.budgets); expect(device.value.resources).toEqual(before.device.value.resources);
    expect(device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
    expect(device.value.liquid_path.invalidated_by).toEqual(before.device.value.liquid_path.invalidated_by);
    expect(input).toEqual(before); expect(Object.isFrozen(result.changes[0].replacement.value.progress)).toBe(true);
  });
  it("当前位置、停止依据、非空针筒及陈旧依赖不足时拒绝预留", () => {
    const mutations = [(input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 999),
      (input: Input) => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents, "value", { volume_nl: { numerator: "25", denominator: "1" }, source_id: fixtureId(41), batch_id: fixtureId(51) }),
      (input: Input) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)];
    for (const mutate of mutations) { const input = structuredClone(fixture()); mutate(input);
      expect(() => addIntakeValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed })); }
  });
  it("缺失或相同输出的配置拒绝切阀，错误传输阶段使用 invalid_state", () => {
    for (const input of [configured(fixture(), undefined), configured(fixture(), { intake_us: 500, dispense_us: 500, settle_ms: 0 })])
      expect(() => AddIntakeValveContext.create(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    const input = structuredClone(fixture()), progress = input.task.value.progress;
    if (progress?.action !== ActionType.Add || progress.completed) throw new Error("Add required.");
    Reflect.set(progress.transfer_progress!, "stage", TransferStage.Lower);
    expect(() => addIntakeValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
  });
  it("错误输出、旧阀版本、稳定时长不足及 UNKNOWN 均保留预留", () => {
    const input = fixture(), reservation = AddIntakeValveReservation.create(input), pending = current(input, reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || observation.result.result_code !== TerminalCode.Ok) throw new Error("Valve terminal required.");
    const terminal = observation.result, payloads = [{ ...terminal.payload, applied_us: reservation.unit.command.params.pulse_width_us + 1 },
      { ...terminal.payload, valve_version: reservation.unit.command.params.valve_version }, { ...terminal.payload, settle_elapsed_ms: -1 }];
    for (const payload of payloads) expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact,
      observation: { ...observation, result: { ...terminal, payload } } } }, fixtureId(6601))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact,
      observation: { ...observation, result: { ...terminal, result_code: TerminalCode.Unknown } } } }, fixtureId(6601))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(reservation.reservation.changes[0].replacement).toEqual(pending.task);
  });
  it("修改输入副本不能改变来源依据，已变化预留不能结算", () => {
    const input = fixture(), reservation = AddIntakeValveReservation.create(input), pending = current(input, reservation), before = structuredClone(reservation.unit);
    Reflect.set(input.task.value.progress!.dependency_versions.sources[0]!, "inventory_version", 2);
    expect(reservation.unit).toEqual(before);
    expect(() => reservation.settle({ ...pending, task: { ...pending.task, version: pending.task.version + 1 } }, binding, saved(reservation), fixtureId(6602))).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    expect(reservation.settle(pending, binding, saved(reservation), fixtureId(6602)).changes[0].replacement.value.progress?.dependency_versions.sources).toEqual(before.dependency_versions.sources);
  });
});
