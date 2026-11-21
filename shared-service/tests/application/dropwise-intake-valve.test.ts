import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { DropwiseIntakeValveContext } from "../../src/application/actions/dropwise-intake-valve-context.js";
import { ValveContextErrorCode as Code } from "../../src/application/actions/valve-context-support.js";
import { DropwiseIntakeValveReservation } from "../../src/application/tasks/transfer/dropwise-intake-valve-transition.js";
import { dropwiseIntakeValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createDropwiseIntakeValveInput as fixture } from "../fixtures/dropwise-intake-valve.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

type Input = ReturnType<typeof fixture>;
function current(input: Input, reservation: DropwiseIntakeValveReservation) { return { ...input, task: reservation.reservation.changes[0].replacement,
  device: reservation.reservation.changes[1].replacement, now_ms: 13000 }; }
function configured(input: Input, configuration: Input["task"]["value"]["snapshot"]["actions"]["transfer_valve"]): Input {
  const { content_hash: _hash, ...snapshot } = input.task.value.snapshot, actions = { ...snapshot.actions };
  if (configuration === undefined) delete actions.transfer_valve; else actions.transfer_valve = configuration;
  const content = { ...snapshot, actions };
  return { ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
}
describe("滴加来源取液阀候选", () => {
  it.each([false, true])("两级预留后完整成功进入Aspirate/pump，保留内容和份量（分数=%s）", fraction => {
    const input = fixture(fraction), before = structuredClone(input), reservation = DropwiseIntakeValveReservation.create(input), pending = current(input, reservation), context = DropwiseIntakeValveContext.create(input);
    expect(reservation.unit).toMatchObject({ node_id: fixtureId(6400), command: { operation: NativeOperation.Valve, params: { pulse_width_us: input.task.value.snapshot.actions.transfer_valve!.intake_us } },
      next_progress: { stage: DropwiseStage.Aspirate, portion_steps: "2", delivered_steps: "0", transfer_progress: { stage: TransferStage.Pump, selected_steps: "23" } } });
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: DropwiseStage.Source, pending_unit_id: reservation.unit.unit_id, transfer_progress: { pending_unit_id: reservation.unit.unit_id } } });
    expect(pending.device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown); expect(pending.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
    const result = reservation.settle(pending, binding, saved(reservation), fixtureId(6600)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(task.value).toMatchObject({ inflight_unit: null, progress: { stage: DropwiseStage.Aspirate, node_index: context.source.progress.node_index + 1, pending_unit_id: null,
      portion_index: 0, portion_steps: "2", portion_delivered_steps: "0", delivered_steps: "0", transfer_progress: { stage: TransferStage.Pump, pending_unit_id: null, selected_steps: "23", confirmed_steps: "0" } } });
    expect(task.value.progress?.dependency_versions).toEqual(context.dependencies(device)); expect(task.value.budgets).toEqual(before.task.value.budgets);
    expect(device.value.resources).toEqual(before.device.value.resources); expect(device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("未到来源、未停止、完整脉冲和旧依赖阻止切阀", () => {
    for (const edit of [(input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 999), (input: Input) => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)]) {
      const input = fixture(true); edit(input); expect(() => dropwiseIntakeValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    }
  });
  it("缺失或相同输出配置拒绝，错误传输阶段使用InvalidState", () => {
    for (const input of [configured(fixture(), undefined), configured(fixture(), { intake_us: 500, dispense_us: 500, settle_ms: 0 })])
      expect(() => DropwiseIntakeValveContext.create(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    const input = fixture(), progress = input.task.value.progress;
    if (progress?.action !== ActionType.Dropwise || progress.completed) throw new Error("Dropwise required.");
    Reflect.set(progress.transfer_progress!, "stage", TransferStage.Lower);
    expect(() => dropwiseIntakeValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
  });
  it("错误输出、旧阀版本、稳定时长不足及UNKNOWN拒绝结算并保留预留", () => {
    const input = fixture(true), reservation = DropwiseIntakeValveReservation.create(input), pending = current(input, reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || observation.result.result_code !== TerminalCode.Ok) throw new Error("Valve terminal required.");
    const terminal = observation.result, payloads = [{ ...terminal.payload, applied_us: reservation.unit.command.params.pulse_width_us + 1 },
      { ...terminal.payload, valve_version: reservation.unit.command.params.valve_version }, { ...terminal.payload, settle_elapsed_ms: reservation.unit.command.params.settle_ms - 1 }];
    for (const payload of payloads) expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, payload } } } }, fixtureId(6601)))
      .toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, result_code: TerminalCode.Unknown } } } }, fixtureId(6601)))
      .toThrowError(expect.objectContaining({ code: Code.InvalidFact })); expect(reservation.reservation.changes[0].replacement).toEqual(pending.task);
  });
  it("输入修改不影响捕获，预留实体变化阻止结算", () => {
    const input = fixture(), reservation = DropwiseIntakeValveReservation.create(input), pending = current(input, reservation), before = structuredClone(reservation.unit);
    Reflect.set(input.task.value.progress!.dependency_versions.sources[0]!, "inventory_version", 2); expect(reservation.unit).toEqual(before);
    expect(() => reservation.settle({ ...pending, task: { ...pending.task, version: pending.task.version + 1 } }, binding, saved(reservation), fixtureId(6602))).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    expect(reservation.settle(pending, binding, saved(reservation), fixtureId(6602)).changes[0].replacement.value.progress?.dependency_versions.sources).toEqual(before.dependency_versions.sources);
  });
});
