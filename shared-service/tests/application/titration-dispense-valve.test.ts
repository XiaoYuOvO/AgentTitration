import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TitrationDispenseValveContext } from "../../src/application/actions/titration-dispense-valve-context.js";
import { ValveContextErrorCode as Code } from "../../src/application/actions/valve-context-support.js";
import { TitrationDispenseValveReservation } from "../../src/application/tasks/titration/titration-dispense-valve-transition.js";
import { titrationDispenseValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createTitrationDispenseValveInput as fixture } from "../fixtures/titration-dispense-valve.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

type Input = Awaited<ReturnType<typeof fixture>>;
function current(input: Input, reservation: TitrationDispenseValveReservation) { return { ...input, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement }; }
function parent(input: Input) { const progress = input.task.value.progress; if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Titration target required."); return progress; }
function configured(input: Input, configuration: Input["task"]["value"]["snapshot"]["actions"]["transfer_valve"]): Input {
  const { content_hash: _hash, ...snapshot } = input.task.value.snapshot, actions = { ...snapshot.actions };
  if (configuration === undefined) delete actions.transfer_valve; else actions.transfer_valve = configuration;
  const content = { ...snapshot, actions }; return { ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
}
describe("滴定目标排液阀候选", () => {
  it.each([false, true])("真实Lower后只切固定排液输出并交接Vision/Done，保留内容和零预算（已完整取液=%s）", async completed => {
    const input = configured(await fixture(completed), { intake_us: 800, dispense_us: 1600, settle_ms: 650 }), before = structuredClone(input);
    const fixed = ValidatedTaskDefinition.create(input.task)!, context = TitrationDispenseValveContext.create(input, fixed), reservation = TitrationDispenseValveReservation.create(input, fixed), pending = current(input, reservation);
    expect(context.target.progress).toEqual(parent(input)); expect(context.task).toEqual(input.task); expect(context.device).toEqual(input.device);
    expect(context.dependencies()).toEqual(parent(input).dependency_versions); expect(parent(input).dependency_versions.sources).toHaveLength(completed ? 1 : 0);
    expect(titrationDispenseValvePolicy.createReservation(input).reservation).toEqual(reservation.reservation); expect(reservation.resources).toEqual([DeviceResource.Valve]);
    expect(reservation.unit).toMatchObject({ command: { operation: NativeOperation.Valve, params: { pulse_width_us: 1600, settle_ms: 650 } },
      next_progress: { stage: TitrationStage.Vision, transfer_progress: { stage: TransferStage.Done, selected_steps: "0", confirmed_steps: "0", pending_unit_id: null } } });
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: TitrationStage.Target, pending_unit_id: reservation.unit.unit_id,
      transfer_progress: { stage: TransferStage.Valve, pending_unit_id: reservation.unit.unit_id } } });
    expect(pending.device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
    expect(pending.device.value.liquid_path.valve.output_us.knowledge).toBe(StateCertainty.Unknown);
    expect(pending.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
    const result = reservation.settle(pending, binding, saved(reservation), fixtureId(7201)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(task.value).toMatchObject({ inflight_unit: null, progress: { stage: TitrationStage.Vision, node_index: context.target.progress.node_index + 1, pending_unit_id: null,
      vision_session_id: parent(input).vision_session_id, budget_nl: "575", used_steps: "0", reserved_steps: "0", dose_epoch: null, active_segment: null,
      refill_request: null, refill_stage: null, final_review: null, endpoint: null, clean_progress: null,
      transfer_progress: { stage: TransferStage.Done, selected_steps: "0", confirmed_steps: "0", pending_unit_id: null } },
      budgets: [{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }] });
    expect(task.value.progress?.dependency_versions).toEqual(context.dependencies(device)); expect(task.value.budgets).toEqual(before.task.value.budgets);
    expect(task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources); expect(task.value.snapshot).toEqual(before.task.value.snapshot);
    expect(device.value.resources).toEqual(before.device.value.resources); expect(device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
    expect(input).toEqual(before); expect(Object.isFrozen(context.target)).toBe(true); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("未到目标、未停止、空或不足一脉冲内容和旧依赖拒绝预留", async () => {
    const base = await fixture();
    for (const edit of [(input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 999),
      (input: Input) => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "0", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "49", denominator: "2" }),
      (input: Input) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)]) {
      const input = structuredClone(base); edit(input); expect(() => titrationDispenseValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    }
  });
  it("固定初值拒绝非零selected、预算占用和已开放窗口", async () => {
    const base = await fixture(true);
    for (const edit of [(input: Input) => Reflect.set(parent(input).transfer_progress!, "selected_steps", "1"),
      (input: Input) => Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "1"),
      (input: Input) => Reflect.set(parent(input), "budget_nl", "576"),
      (input: Input) => Reflect.set(parent(input), "dose_epoch", fixtureId(7202))]) {
      const input = structuredClone(base); edit(input); expect(() => titrationDispenseValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    }
  });
  it("缺失或相同输出配置及非Target/Valve阶段拒绝切阀", async () => {
    const base = await fixture();
    for (const input of [configured(structuredClone(base), undefined), configured(structuredClone(base), { intake_us: 500, dispense_us: 500, settle_ms: 0 })])
      expect(() => titrationDispenseValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    for (const stage of [TitrationStage.Source, TitrationStage.Vision]) {
      const input = structuredClone(base); Reflect.set(parent(input), "stage", stage);
      expect(() => TitrationDispenseValveReservation.create(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    }
    const input = structuredClone(base); Reflect.set(parent(input).transfer_progress!, "stage", TransferStage.Lower);
    expect(() => titrationDispenseValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
  });
  it("错误输出、旧阀版本、稳定时长不足和UNKNOWN不能结算", async () => {
    const input = await fixture(), reservation = TitrationDispenseValveReservation.create(input), pending = current(input, reservation), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || observation.result.result_code !== TerminalCode.Ok) throw new Error("Valve terminal required.");
    const terminal = observation.result;
    for (const payload of [{ ...terminal.payload, applied_us: reservation.unit.command.params.pulse_width_us + 1 }, { ...terminal.payload, valve_version: reservation.unit.command.params.valve_version },
      { ...terminal.payload, settle_elapsed_ms: reservation.unit.command.params.settle_ms - 1 }])
      expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, payload } } } }, fixtureId(7203))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, result_code: TerminalCode.Unknown } } } }, fixtureId(7203))).toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(pending.task).toEqual(reservation.reservation.changes[0].replacement);
  });
  it("捕获深冻结且原输入修改无影响，当前两实体变化阻止结算", async () => {
    const input = await fixture(true), context = TitrationDispenseValveContext.create(input), reservation = TitrationDispenseValveReservation.create(input), pending = current(input, reservation), before = structuredClone(reservation.unit);
    Reflect.set(parent(input).dependency_versions.sources[0]!, "inventory_version", 99); expect(reservation.unit).toEqual(before);
    expect(context.target.progress).not.toEqual(parent(input)); expect(Object.isFrozen(context.target.progress.dependency_versions.sources)).toBe(true);
    expect(Object.isFrozen(reservation.unit.next_progress)).toBe(true); expect(Object.isFrozen(reservation.reservation.changes[0].replacement.value)).toBe(true);
    for (const changed of [{ ...pending, task: { ...pending.task, version: pending.task.version + 1 } }, { ...pending, device: { ...pending.device, version: pending.device.version + 1 } }])
      expect(() => reservation.settle(changed, binding, saved(reservation), fixtureId(7204))).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
  });
});
