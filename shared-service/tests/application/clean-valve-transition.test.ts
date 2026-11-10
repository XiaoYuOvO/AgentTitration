import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { DeviceUnitSchema } from "../../../contracts/src/execution-unit.js";
import { PhysicalKnowledge, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanValveReservation } from "../../src/application/tasks/clean-valve-transition.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "../fixtures/action-context.js";
import { createCleanPositionContext } from "../fixtures/clean-position.js";
import { createWaterValveObservation as saved, waterValveBinding as binding } from "../fixtures/water-valve.js";

function parent(input: ActionContext) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required."); return progress;
}
function fixture(): ActionContext {
  const input = structuredClone(createCleanPositionContext(CleanStage.IntakeValve)), snapshot = input.task.value.snapshot;
  Reflect.set(snapshot.actions.pre_clean, "intake_us", 700); Reflect.set(snapshot.actions.pre_clean, "valve_settle_ms", 650);
  const { content_hash: _hash, ...content } = snapshot; Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
  const fixed = ValidatedTaskDefinition.create(input.task); if (!fixed) throw new Error("Fixed add required.");
  const clean = parent(input).clean_progress; if (!clean) throw new Error("Pre-clean required.");
  const target = fixed.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: clean.waste_id }), resources = input.device.value.resources;
  for (const [axis, position] of [[resources.X, target.x_steps], [resources.Y, target.y_steps], [resources.Z, target.z_steps]] as const) Reflect.set(axis.position, "value", position);
  Reflect.set(input.device.value.capabilities, DeviceResource.Valve, input.device.value.capabilities.X);
  Reflect.set(parent(input), "dependency_versions", intakeDependencyVersions(input.device, [])); return input;
}
function current(input: ActionContext, reservation: CleanValveReservation): ActionContext {
  return { ...input, now_ms: 1500, task: reservation.reservation.changes[0].replacement, device: reservation.reservation.changes[1].replacement };
}
describe("前置清洗取液阀候选", () => {
  it("使用清洗阀参数，预留保持原阶段、针筒和预算", () => {
    const input = fixture(), before = structuredClone(input), reservation = CleanValveReservation.create(input), { unit } = reservation;
    expect(createValidator(DeviceUnitSchema)(unit).valid).toBe(true);
    expect(unit.command).toEqual({ operation: NativeOperation.Valve, params: { pulse_width_us: 700, settle_ms: 650, valve_version: 2 } });
    expect(input.task.value.snapshot.actions.transfer_valve?.intake_us).toBe(500);
    expect(unit).toMatchObject({ node_id: fixtureId(230), next_progress: { stage: AddStage.PreClean, pending_unit_id: null,
      node_index: parent(input).node_index + 1, clean_progress: { stage: CleanStage.Aspirate, pending_unit_id: null, cycle_index: 0 } } });
    const [task, device] = reservation.reservation.changes;
    expect(reservation.reservation.phase).toBe(EffectCommitPhase.Reserve);
    expect(task.replacement.value).toMatchObject({ inflight_unit: unit, progress: { node_index: parent(input).node_index,
      pending_unit_id: unit.unit_id, clean_progress: { stage: CleanStage.IntakeValve, pending_unit_id: unit.unit_id } } });
    expect(device.replacement.value.liquid_path).toMatchObject({ knowledge: PhysicalKnowledge.Unknown,
      valve: { output_us: { knowledge: PhysicalKnowledge.Unknown, candidate: { value: 1500 } } } });
    expect(device.replacement.value.liquid_path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents);
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets); expect(reservation.resources).toEqual([DeviceResource.Valve]);
    expect(Object.isFrozen(unit.next_progress.clean_progress)).toBe(true); expect(input).toEqual(before);
  });
  it("完整成功后进入取液泵，恢复原液路并刷新完整父依赖", () => {
    const input = fixture(), reservation = CleanValveReservation.create(input), result = reservation.settle(current(input, reservation), binding, saved(reservation), fixtureId(1100));
    const [task, device] = result.changes, path = device.replacement.value.liquid_path;
    expect(result).toMatchObject({ phase: EffectCommitPhase.Settle, input_event_ids: [fixtureId(1001)], action_result: null });
    expect(task.replacement.value).toMatchObject({ task_version: 3, progress_seq: 2, inflight_unit: null, progress: { stage: AddStage.PreClean,
      pending_unit_id: null, delivered_steps: "0", batch_steps: "0", clean_progress: { stage: CleanStage.Aspirate, pending_unit_id: null, cycle_index: 0 } } });
    expect(parent({ ...input, task: task.replacement }).clean_progress).toEqual({ ...parent(input).clean_progress, stage: CleanStage.Aspirate, pending_unit_id: null });
    expect(task.replacement.value.progress?.dependency_versions).toEqual(intakeDependencyVersions(device.replacement, []));
    expect(path).toMatchObject({ knowledge: PhysicalKnowledge.Known, version: 9, valve: { valve_version: 4, output_us: { value: 700, knowledge: PhysicalKnowledge.Known } } });
    expect(path.syringe_contents).toEqual(input.device.value.liquid_path.syringe_contents); expect(path.last_completed_action).toBeNull();
    expect(device.replacement.value.resources).toEqual(input.device.value.resources); expect(result.changes).toHaveLength(2);
    expect(task.replacement.value.budgets).toEqual(input.task.value.budgets); expect(Object.isFrozen(path)).toBe(true);
  });
  it("非空针筒拒绝准备", () => {
    const input = fixture(), contents = input.device.value.liquid_path.syringe_contents;
    if (contents.knowledge !== PhysicalKnowledge.Known) throw new Error("Known contents required.");
    Reflect.set(contents.value, "volume_nl", { numerator: "1", denominator: "7" });
    expect(() => CleanValveReservation.create(input)).toThrow();
  });
  it("未知针筒即使保留空候选也拒绝准备", () => {
    const input = fixture(), path = input.device.value.liquid_path, contents = path.syringe_contents;
    if (contents.knowledge !== PhysicalKnowledge.Known) throw new Error("Known contents required.");
    Reflect.set(path, "knowledge", PhysicalKnowledge.Unknown); Reflect.set(path, "syringe_contents", { knowledge: PhysicalKnowledge.Unknown, value: null,
      basis: null, evidence_ids: [], device_state_version: 1, candidate: { value: contents.value, basis: contents.basis, evidence_ids: contents.evidence_ids, device_state_version: 1 },
      unknown_reason: PhysicalUnknownReason.OperationUnknown }); expect(() => CleanValveReservation.create(input)).toThrow();
  });
  it("旧液路依赖拒绝准备", () => {
    const input = fixture(); Reflect.set(input.device.value.liquid_path, "version", input.device.value.liquid_path.version + 1);
    expect(() => CleanValveReservation.create(input)).toThrow();
  });
  it("未到废液位拒绝准备", () => {
    const input = fixture(), position = input.device.value.resources.X.position;
    if (position.knowledge !== PhysicalKnowledge.Known) throw new Error("Known position required.");
    Reflect.set(position, "value", position.value + 1); expect(() => CleanValveReservation.create(input)).toThrow();
  });
  it("下针停止未知拒绝准备", () => {
    const input = fixture(); Reflect.set(input.device.value.resources.Z, "stopped", { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null,
      evidence_ids: [], device_state_version: 1, candidate: null, unknown_reason: PhysicalUnknownReason.OperationUnknown });
    expect(() => CleanValveReservation.create(input)).toThrow();
  });
  it.each([CleanStage.Lower, CleanStage.DispenseValve])("其他清洗阶段 %s 拒绝准备", stage => {
    const input = fixture(), clean = parent(input).clean_progress; if (!clean) throw new Error("Pre-clean required.");
    Reflect.set(clean, "stage", stage); expect(() => CleanValveReservation.create(input)).toThrow();
  });
  it("非成功终态拒绝结算", () => {
    const input = fixture(), reservation = CleanValveReservation.create(input), fact = saved(reservation);
    const rejected = { ...fact, fact: { ...fact.fact, observation: { kind: ObservationKind.Terminal, result: {
      operation: NativeOperation.Valve, result_code: TerminalCode.Rejected, effect: Effect.None, basis: EvidenceBasis.Software, reason: "BUSY" } } } } as const;
    expect(() => reservation.settle(current(input, reservation), binding, rejected, fixtureId(1100))).toThrow();
  });
  it("旧预留实体拒绝成功结算", () => {
    const input = fixture(), reservation = CleanValveReservation.create(input);
    expect(() => reservation.settle(input, binding, saved(reservation), fixtureId(1100))).toThrow();
  });
  it.each(["applied_us", "valve_version", "settle_elapsed_ms"] as const)("终态 %s 不匹配拒绝成功结算", field => {
    const input = fixture(), reservation = CleanValveReservation.create(input), fact = saved(reservation), observation = fact.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.Valve
      || observation.result.result_code !== TerminalCode.Ok) throw new Error("Successful valve terminal required.");
    const invalid = { applied_us: 701, valve_version: reservation.unit.command.params.valve_version, settle_elapsed_ms: 649 };
    Reflect.set(observation.result.payload, field, invalid[field]);
    expect(() => reservation.settle(current(input, reservation), binding, fact, fixtureId(1100))).toThrow();
  });
});
