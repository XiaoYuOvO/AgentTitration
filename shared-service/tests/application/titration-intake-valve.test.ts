import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TitrationIntakeValveContext } from "../../src/application/actions/titration-intake-valve-context.js";
import { ValveContextErrorCode as Code } from "../../src/application/actions/valve-context-support.js";
import { TitrationIntakeValveReservation } from "../../src/application/tasks/titration/titration-intake-valve-transition.js";
import { titrationIntakeValvePolicy } from "../../src/application/tasks/primitives/valve-execution-policy.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createTitrationIntakeValveInput as fixture } from "../fixtures/titration-intake-valve.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

type Input = Awaited<ReturnType<typeof fixture>>;
function current(input: Input, reservation: TitrationIntakeValveReservation) { return { ...input, task: reservation.reservation.changes[0].replacement,
  device: reservation.reservation.changes[1].replacement, now_ms: 13000 }; }
function configured(input: Input, configuration: Input["task"]["value"]["snapshot"]["actions"]["transfer_valve"]): Input {
  const { content_hash: _hash, ...snapshot } = input.task.value.snapshot, actions = { ...snapshot.actions };
  if (configuration === undefined) delete actions.transfer_valve; else actions.transfer_valve = configuration;
  const content = { ...snapshot, actions };
  return { ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
}
describe("滴定来源取液阀候选", () => {
  it.each([false, true])("两级预留后完整成功进入Aspirate/pump，保留选量及预算（分数=%s）", async fraction => {
    const input = await fixture(fraction), before = structuredClone(input), fixed = ValidatedTaskDefinition.create(input.task)!;
    const reservation = TitrationIntakeValveReservation.create(input, fixed), pending = current(input, reservation), context = TitrationIntakeValveContext.create(input, fixed);
    const selected_steps = fraction ? "199999" : "200000", parent = context.source.progress;
    expect(context.task).toEqual(before.task); expect(context.device).toEqual(before.device); expect(reservation.resources).toEqual([DeviceResource.Valve]);
    expect(reservation.unit).toMatchObject({ node_id: fixtureId(6400), command: context.command,
      next_progress: { stage: TitrationStage.Aspirate, node_index: parent.node_index + 1, budget_nl: "575", used_steps: "0", reserved_steps: "0",
        vision_session_id: parent.vision_session_id, transfer_progress: { stage: TransferStage.Pump, selected_steps, confirmed_steps: "0" } } });
    expect(context.command).toMatchObject({ operation: NativeOperation.Valve, params: { pulse_width_us: input.task.value.snapshot.actions.transfer_valve!.intake_us,
      settle_ms: input.task.value.snapshot.actions.transfer_valve!.settle_ms } });
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit, progress: { stage: TitrationStage.Source, pending_unit_id: reservation.unit.unit_id,
      transfer_progress: { stage: TransferStage.Valve, pending_unit_id: reservation.unit.unit_id } } });
    expect(pending.device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Unknown,
      valve: { output_us: { knowledge: StateCertainty.Unknown, unknown_reason: PhysicalUnknownReason.OperationUnknown } } });
    expect(pending.device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
    const result = reservation.settle(pending, binding, saved(reservation), fixtureId(6600)), task = result.changes[0].replacement, device = result.changes[1].replacement;
    expect(task.value).toMatchObject({ inflight_unit: null, progress: { stage: TitrationStage.Aspirate, node_index: parent.node_index + 1, pending_unit_id: null,
      budget_nl: "575", used_steps: "0", reserved_steps: "0", vision_session_id: parent.vision_session_id,
      transfer_progress: { stage: TransferStage.Pump, pending_unit_id: null, selected_steps, confirmed_steps: "0" } } });
    expect(task.value.progress?.dependency_versions).toEqual(context.dependencies(device)); expect(task.value.progress?.dependency_versions.sources).toEqual(parent.dependency_versions.sources);
    expect(task.value.budgets).toEqual(before.task.value.budgets); expect(task.value.budgets).toMatchObject([{ budget_nl: "575", used_steps: "0", reserved_steps: "0" }]);
    expect(task.value.acceptance_resources).toEqual(before.task.value.acceptance_resources);
    expect(task.value.snapshot).toEqual(before.task.value.snapshot); expect(device.value.resources).toEqual(before.device.value.resources);
    expect(device.value.liquid_path.syringe_contents).toEqual(before.device.value.liquid_path.syringe_contents);
    expect(device.value.liquid_path.last_source).toEqual(before.device.value.liquid_path.last_source); expect(input.inventories).toEqual(before.inventories);
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });
  it("未到来源、未停止、完整脉冲和旧依赖阻止切阀", async () => {
    const base = await fixture(true);
    for (const edit of [(input: Input) => Reflect.set(input.device.value.resources.X.position, "value", 999), (input: Input) => Reflect.set(input.device.value.resources.Z.stopped, "value", false),
      (input: Input) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "25", denominator: "1" }),
      (input: Input) => Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1)]) {
      const input = structuredClone(base); edit(input); expect(() => titrationIntakeValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
    }
  });
  it("缺失或相同输出配置拒绝", async () => {
    const base = await fixture();
    for (const input of [configured(base, undefined), configured(base, { intake_us: 500, dispense_us: 500, settle_ms: 0 })])
      expect(() => TitrationIntakeValveContext.create(input)).toThrowError(expect.objectContaining({ code: Code.PreconditionFailed }));
  });
  it("错误父阶段和传输阶段映射InvalidState", async () => {
    const base = await fixture();
    for (const parentStage of [false, true]) {
      const input = structuredClone(base), progress = input.task.value.progress;
      if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Titration required.");
      if (parentStage) Reflect.set(progress, "stage", TitrationStage.Inspect); else Reflect.set(progress.transfer_progress, "stage", TransferStage.Lower);
      expect(() => TitrationIntakeValveContext.create(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
      expect(() => titrationIntakeValvePolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    }
  });
  it("错误输出、旧阀版本、稳定时长不足及UNKNOWN拒绝结算并保留预留", async () => {
    const input = await fixture(true), reservation = TitrationIntakeValveReservation.create(input), pending = current(input, reservation), before = structuredClone(pending), good = saved(reservation), observation = good.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve || observation.result.result_code !== TerminalCode.Ok) throw new Error("Valve terminal required.");
    const terminal = observation.result, payloads = [{ ...terminal.payload, applied_us: reservation.unit.command.params.pulse_width_us + 1 },
      { ...terminal.payload, valve_version: reservation.unit.command.params.valve_version }, { ...terminal.payload, settle_elapsed_ms: reservation.unit.command.params.settle_ms - 1 }];
    for (const payload of payloads) expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, payload } } } }, fixtureId(6601)))
      .toThrowError(expect.objectContaining({ code: Code.InvalidFact }));
    expect(() => reservation.settle(pending, binding, { ...good, fact: { ...good.fact, observation: { ...observation, result: { ...terminal, result_code: TerminalCode.Unknown } } } }, fixtureId(6601)))
      .toThrowError(expect.objectContaining({ code: Code.InvalidFact })); expect(pending).toEqual(before);
  });
  it("输入修改不影响捕获，预留实体变化阻止结算", async () => {
    const input = await fixture(), reservation = TitrationIntakeValveReservation.create(input), pending = current(input, reservation), before = structuredClone(reservation.unit);
    Reflect.set(input.task.value.progress!.dependency_versions.sources[0]!, "inventory_version", 2); expect(reservation.unit).toEqual(before);
    expect(() => reservation.settle({ ...pending, task: { ...pending.task, version: pending.task.version + 1 } }, binding, saved(reservation), fixtureId(6602))).toThrowError(expect.objectContaining({ code: Code.InvalidState }));
    expect(reservation.settle(pending, binding, saved(reservation), fixtureId(6602)).changes[0].replacement.value.progress?.dependency_versions.sources).toEqual(before.dependency_versions.sources);
  });
});
