import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceStateEvidenceSchema } from "../../../contracts/src/device-state-commit.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { EffectDestinationKind, MemberEffectKind } from "../../../contracts/src/journal-schema.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../contracts/src/simulation-commit.js";
import { ActiveSegmentPhase } from "../../../contracts/src/titration-progress.js";
import { TitrationSegmentRequestSchema } from "../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { intakeDependencyVersions, PumpContextErrorCode } from "../../src/application/actions/transfer/index.js";
import { TitrationSegmentContext, TitrationSegmentError, TitrationSegmentErrorCode as Code } from "../../src/application/tasks/titration/titration-segment-context.js";
import type { TitrationSegmentInput } from "../../src/application/tasks/titration/titration-segment-context.js";
import { TitrationSegmentReservation } from "../../src/application/tasks/titration/titration-segment-transition.js";
import { dropwiseDispensePumpPolicy } from "../../src/application/tasks/transfer/dropwise/index.js";
import type { SavedPumpObservation } from "../../src/application/tasks/primitives/index.js";
import { minimumRequestNl, nominalVolumeNl, quantizeVolumeNl, volumeMlToNl } from "../../src/domain/numeric.js";
import { createTitrationSegmentFixture as fixture, matchSegmentWindowTask, segmentCurrent, segmentParent, segmentPumpObservation } from "../fixtures/titration-segment.js";

function expectDeepFrozen(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const child of Object.values(value)) expectDeepFrozen(child);
}
function selectedSteps(input: TitrationSegmentInput): bigint {
  return quantizeVolumeNl(volumeMlToNl(input.request.volume_ml), input.task.value.snapshot.calibrations.SYRINGE);
}

describe("滴定有限加液段纯候选", () => {
  it("撤销未发送段时保留预留后发布的新代次和针筒状态", async () => {
    const { input } = await fixture(), reservation = TitrationSegmentReservation.create(input);
    const base = segmentCurrent(reservation);
    const newDevice = { ...base.device, version: base.device.version + 1, value: { ...base.device.value,
      device_state_version: base.device.value.device_state_version + 1, communication_generation: randomUUID() } };
    const settled = reservation.settleNotSent({ ...base, device: newDevice }, randomUUID(), randomUUID(), true);
    expect(settled.changes[1].replacement.value).toEqual({ ...newDevice.value, device_state_version: newDevice.value.device_state_version + 1 });
    expect(settled.changes[1].replacement.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
  });
  it.each([false, true])("消费窗口并预留单个目标管排液段，原机械Done和已用保持（完整取液=%s）", async completed => {
    const { input } = await fixture(completed), before = structuredClone(input), parent = segmentParent(input), steps = selectedSteps(input);
    expect(createValidator(TitrationSegmentRequestSchema)(input.request).valid).toBe(true);
    const context = TitrationSegmentContext.create(input), reservation = TitrationSegmentReservation.create(input), pending = segmentCurrent(reservation);
    expect(parent.dependency_versions.sources).toHaveLength(completed ? 1 : 0);
    expect(reservation.resources).toEqual([DeviceResource.Syringe]);
    expect(() => dropwiseDispensePumpPolicy.createReservation(input)).toThrowError(expect.objectContaining({ code: PumpContextErrorCode.InvalidState }));
    expect(reservation.unit).toMatchObject({ unit_id: input.execution_identity.unit_id, operation_id: input.execution_identity.operation_id,
      node_id: parent.node_id, plan_revision: input.request.plan_revision,
      command: { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe,
        delta_steps: -Number(steps) * input.task.value.snapshot.resource_profiles.SYRINGE.direction } },
      member_effects: [{ kind: MemberEffectKind.Dispense, source_id: parent.transfer_progress!.source_id,
        batch_id: parent.transfer_progress!.batch_id, calibration_id: parent.transfer_progress!.calibration_id,
        calibration_version: parent.transfer_progress!.calibration_version, destination: { kind: EffectDestinationKind.Target, tube_id: 0 } }] });
    expect(reservation.unit.member_effects[0]!.requested_steps).toBe(reservation.unit.command.params.delta_steps.toString());
    expect(reservation.reservation).toMatchObject({ phase: EffectCommitPhase.Reserve, action_result: null,
      input_event_ids: [input.window.receipt.event_id],
      settlement_keys: [singleMemberSettlementKey(reservation.unit.operation_id, EffectCommitPhase.Reserve)] });
    expect(reservation.reservation.changes).toHaveLength(2);
    expect(pending.task.value).toMatchObject({ inflight_unit: reservation.unit,
      budgets: [{ used_steps: parent.used_steps, reserved_steps: steps.toString() }],
      progress: { stage: TitrationStage.Vision, dose_epoch: null, used_steps: parent.used_steps, reserved_steps: steps.toString(),
        pending_unit_id: reservation.unit.unit_id, active_segment: { request_id: input.request.request_id,
          logical_operation_id: input.request.logical_operation_id, operation_id: reservation.unit.operation_id,
          unit_id: reservation.unit.unit_id, dose_epoch: input.request.dose_epoch, reserved_steps: steps.toString(), phase: ActiveSegmentPhase.Reserved } } });
    expect(segmentParent(pending).transfer_progress).toEqual(parent.transfer_progress);
    expect(pending.device.value).toMatchObject({ resources: { SYRINGE: { position: { knowledge: StateCertainty.Unknown,
      candidate: { value: input.device.value.resources.SYRINGE.position.value } } } },
      liquid_path: { knowledge: StateCertainty.Unknown, syringe_contents: { knowledge: StateCertainty.Unknown,
        candidate: { value: input.device.value.liquid_path.syringe_contents.value } } } });
    expect(input).toEqual(before);
    for (const value of [context, reservation, reservation.resources, reservation.unit, reservation.reservation]) expectDeepFrozen(value);
    const captured = structuredClone(reservation.reservation);
    Reflect.set(input.request, "volume_ml", 1); Reflect.set(input.execution_identity, "unit_id", randomUUID());
    Reflect.set(input.task.value.budgets[0]!, "reserved_steps", "999");
    Reflect.set(input.window.receipt, "event_id", randomUUID());
    expect(reservation.reservation).toEqual(captured);
  });

  it("严格请求和执行身份拒绝多余字段、非法体积、非1nl步长及不足一脉冲", async () => {
    const { input } = await fixture(), validRequest = createValidator(TitrationSegmentRequestSchema);
    for (const request of [{ ...input.request, extra: true }, { ...input.request, request_id: "invalid" },
      { ...input.request, plan_revision: 0 }, ...[0, -1, "0.0001", Number.NaN, Number.POSITIVE_INFINITY].map(volume_ml => ({ ...input.request, volume_ml }))]) {
      expect(validRequest(request).valid).toBe(false);
      expect(() => TitrationSegmentContext.create({ ...input, request } as TitrationSegmentInput)).toThrowError(expect.objectContaining({ code: Code.InvalidInput }));
    }
    for (const execution_identity of [{ ...input.execution_identity, unit_id: "invalid" },
      { ...input.execution_identity, operation_id: "invalid" }]) {
      expect(() => TitrationSegmentReservation.create({ ...input, execution_identity })).toThrowError(expect.objectContaining({ code: Code.InvalidInput }));
    }
    const belowStep = Number(minimumRequestNl(input.task.value.snapshot.calibrations.SYRINGE) - 1n) / 1e6;
    for (const volume_ml of [0.0000001, belowStep])
      expect(() => TitrationSegmentReservation.create({ ...input, request: { ...input.request, volume_ml } })).toThrowError(expect.objectContaining({ code: Code.InvalidInput }));
  });

  it("范围、旧窗口、非空段及两处预算不匹配均拒绝", async () => {
    const { input } = await fixture();
    for (const key of ["service_instance_id", "task_id", "action_id", "vision_session_id", "dose_epoch"] as const) {
      const changed = structuredClone(input); Reflect.set(changed.request, key, randomUUID());
      expect(() => TitrationSegmentReservation.create(changed)).toThrow(TitrationSegmentError);
    }
    const reserved = TitrationSegmentReservation.create(input), active = segmentParent(segmentCurrent(reserved)).active_segment;
    const mutations: ((value: TitrationSegmentInput) => void)[] = [
      value => Reflect.set(value.request, "plan_revision", value.request.plan_revision + 1),
      value => Reflect.set(value.task.value, "task_version", value.task.value.task_version + 1),
      value => Reflect.set(value.window.commit.payload.binding, "project_hash", "f".repeat(64)),
      value => Reflect.set(value.window.commit.payload.binding, "device_version", value.window.commit.payload.binding.device_version + 1),
      value => Reflect.set(value.window.commit.payload.binding, "task_version", value.window.commit.payload.binding.task_version + 1),
      value => Reflect.set(value.window.receipt, "event_id", "invalid"),
      value => Reflect.set(value.window.commit, "extra", true),
      value => { Reflect.set(segmentParent(value), "active_segment", active); matchSegmentWindowTask(value); },
      value => { Reflect.set(value.task.value.budgets[0]!, "used_steps", "1"); matchSegmentWindowTask(value); },
      value => { Reflect.set(segmentParent(value), "reserved_steps", "1"); matchSegmentWindowTask(value); },
    ];
    for (const mutate of mutations) {
      const changed = structuredClone(input); mutate(changed);
      expect(() => TitrationSegmentContext.create(changed)).toThrow(TitrationSegmentError);
    }
    expect(() => TitrationSegmentReservation.create({ ...input, ...segmentCurrent(reserved) })).toThrow(TitrationSegmentError);
  });

  it("超预算整段拒绝，同单位上限和建议量可作为新请求重新提交", async () => {
    const { input } = await fixture(), parent = segmentParent(input), calibration = input.task.value.snapshot.calibrations.SYRINGE;
    const totalSteps = BigInt(parent.budget_nl) * BigInt(calibration.reference_steps) / BigInt(calibration.reference_nl), used = totalSteps - 2n;
    Reflect.set(parent, "used_steps", used.toString()); Reflect.set(input.task.value.budgets[0]!, "used_steps", used.toString());
    matchSegmentWindowTask(input);
    const before = structuredClone(input);
    let rejection: unknown;
    try { TitrationSegmentReservation.create(input); } catch (error) { rejection = error; }
    expect(rejection).toBeInstanceOf(TitrationSegmentError);
    if (!(rejection instanceof TitrationSegmentError)) throw new Error("Budget rejection required.");
    expect(rejection.code).toBe(Code.BudgetExceeded);
    expect(rejection.max_available_volume_ml).toBe(0.00005);
    expect(rejection.suggested_volume_ml).toBe(0.00005);
    expect(input).toEqual(before);
    const request = { ...input.request, request_id: randomUUID(), logical_operation_id: randomUUID(), volume_ml: rejection.suggested_volume_ml! };
    const retry = TitrationSegmentReservation.create({ ...input, request });
    expect(Math.abs(retry.unit.command.params.delta_steps)).toBe(2);
    expect(segmentParent(segmentCurrent(retry))).toMatchObject({ used_steps: used.toString(), reserved_steps: "2" });
  });

  it("预算和容量允许但可信同批次内容不足时返回refill_required且保持原输入", async () => {
    const { input } = await fixture(), minimum = minimumRequestNl(input.task.value.snapshot.calibrations.SYRINGE);
    Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: (minimum - 1n).toString(), denominator: "1" });
    const before = structuredClone(input);
    expect(() => TitrationSegmentReservation.create(input)).toThrowError(expect.objectContaining({ code: Code.RefillRequired }));
    expect(input).toEqual(before);
    expect(segmentParent(input)).toMatchObject({ active_segment: null, reserved_steps: "0", dose_epoch: input.request.dose_epoch });
    expect(input.task.value.inflight_unit).toBeNull();
  });

  it("机械位置、停止、阀路、陈旧依赖及源批次在本次候选重新检查", async () => {
    const { input } = await fixture(true);
    const mutations: ((value: TitrationSegmentInput) => void)[] = [
      value => Reflect.set(value.device.value.resources.X.position, "value", value.device.value.resources.X.position.value! + 1),
      value => Reflect.set(value.device.value.resources.Z.stopped, "value", false),
      value => Reflect.set(value.device.value.liquid_path.valve.output_us, "value", value.task.value.snapshot.actions.transfer_valve!.intake_us),
      value => Reflect.set(value.device.value.liquid_path, "version", value.device.value.liquid_path.version + 1),
      value => Reflect.set(value.device.value.liquid_path.syringe_contents.value!, "batch_id", randomUUID()),
      value => Reflect.set(value.device.value.liquid_path.syringe_contents.value!, "source_id", randomUUID()),
      value => { Reflect.set(value.task.value.acceptance_resources!, "models", []); matchSegmentWindowTask(value); },
    ];
    for (const mutate of mutations) {
      const changed = structuredClone(input); mutate(changed); const before = structuredClone(changed);
      expect(() => TitrationSegmentReservation.create(changed)).toThrow(TitrationSegmentError);
      expect(changed).toEqual(before);
    }
  });

  it("完整成功精确减少针筒余量，两处预留转已用，库存、输入和原预留保持", async () => {
    for (const completed of [false, true]) {
      const { input, inventories } = await fixture(completed), original = structuredClone({ input, inventories }), steps = selectedSteps(input);
      const reservation = TitrationSegmentReservation.create(input), reserved = structuredClone(reservation.reservation), pending = segmentCurrent(reservation);
      const { binding, saved } = segmentPumpObservation(input, reservation), observationBefore = structuredClone({ binding, saved });
      const result = reservation.settle(pending, binding, saved, randomUUID()), task = result.changes[0].replacement, device = result.changes[1].replacement;
      const parent = segmentParent(input), after = segmentParent({ task });
      expect(result).toMatchObject({ phase: EffectCommitPhase.Settle, input_event_ids: [saved.receipt.event_id],
        settlement_keys: [singleMemberSettlementKey(reservation.unit.operation_id, EffectCommitPhase.Settle)] });
      expect(result.changes).toHaveLength(2);
      expect(task.value).toMatchObject({ inflight_unit: null, budgets: [{ used_steps: steps.toString(), reserved_steps: "0" }],
        progress: { stage: TitrationStage.Vision, node_index: parent.node_index + 1, used_steps: steps.toString(), reserved_steps: "0",
          dose_epoch: null, active_segment: null, pending_unit_id: null, refill_request: null } });
      expect(after.transfer_progress).toEqual(parent.transfer_progress);
      expect(after.transfer_progress?.stage).toBe(TransferStage.Done);
      expect(after.dependency_versions).toEqual(intakeDependencyVersions(device, parent.dependency_versions.sources));
      const oldVolume = input.device.value.liquid_path.syringe_contents.value!.volume_nl,
        newVolume = device.value.liquid_path.syringe_contents.value!.volume_nl,
        delivered = nominalVolumeNl(steps, input.task.value.snapshot.calibrations.SYRINGE);
      expect(BigInt(oldVolume.numerator) * BigInt(newVolume.denominator) * BigInt(delivered.denominator)
        - BigInt(newVolume.numerator) * BigInt(oldVolume.denominator) * BigInt(delivered.denominator))
        .toBe(BigInt(delivered.numerator) * BigInt(oldVolume.denominator) * BigInt(newVolume.denominator));
      expect(device.value.liquid_path).toMatchObject({ knowledge: StateCertainty.Known,
        syringe_contents: { knowledge: StateCertainty.Known, basis: PhysicalBasis.CommandDerived,
          value: { source_id: parent.transfer_progress!.source_id, batch_id: parent.transfer_progress!.batch_id } } });
      expect(device.value.resources.SYRINGE.position.value).toBe(input.device.value.resources.SYRINGE.position.value! + reservation.unit.command.params.delta_steps);
      expect(device.value.resources.SYRINGE.resource_version).toBe(reservation.unit.command.params.pump_version + 2);
      expect({ input, inventories }).toEqual(original); expect({ binding, saved }).toEqual(observationBefore);
      expect(reservation.reservation).toEqual(reserved);
      expectDeepFrozen(result);
    }
  });

  it("合法UNKNOWN、部分量、错误实例代次编号及陈旧两实体拒绝结算并保留预留", async () => {
    const { input } = await fixture(), reservation = TitrationSegmentReservation.create(input), pending = segmentCurrent(reservation);
    const { binding, saved } = segmentPumpObservation(input, reservation), before = structuredClone(reservation.reservation), observation = saved.fact.observation;
    if (observation.kind !== ObservationKind.Terminal || observation.result.operation !== NativeOperation.PumpMove || observation.result.result_code !== TerminalCode.Ok)
      throw new Error("Successful PMOVE observation required.");
    const terminal = observation.result;
    const unknown: SavedPumpObservation = { ...saved, fact: { ...saved.fact, observation: { ...observation,
      result: { ...terminal, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown,
        payload: { ...terminal.payload, sent_steps: null, board_delta: null } } } } };
    const { event_id, ...fact } = unknown.fact;
    expect(createValidator(DeviceStateEvidenceSchema)({ event_id, fact }).valid).toBe(true);
    const partialSteps = terminal.payload.requested_steps + 1;
    const facts: SavedPumpObservation[] = [unknown,
      { ...saved, fact: { ...saved.fact, observation: { ...observation, result: { ...terminal, effect: Effect.Partial,
        payload: { ...terminal.payload, sent_steps: partialSteps, board_delta: partialSteps } } } } },
      { ...saved, fact: { ...saved.fact, originating_service_instance_id: randomUUID() } },
      { ...saved, fact: { ...saved.fact, originating_communication_generation: randomUUID() } },
      { ...saved, fact: { ...saved.fact, observed_communication_generation: randomUUID() } },
      { ...saved, fact: { ...saved.fact, pico_request_id: binding.pico_request_id + 1 } },
      { ...saved, fact: { ...saved.fact, operation_id: randomUUID() } },
      { ...saved, fact: { ...saved.fact, observation: { ...observation, result: { ...terminal,
        payload: { ...terminal.payload, resource_version: reservation.unit.command.params.pump_version } } } } },
    ];
    for (const invalid of facts)
      expect(() => reservation.settle(pending, binding, invalid, randomUUID())).toThrowError(expect.objectContaining({ code: PumpContextErrorCode.InvalidFact }));
    for (const invalid of [{ ...binding, service_instance_id: randomUUID() }, { ...binding, communication_generation: randomUUID() },
      { ...binding, operation_id: randomUUID() }, { ...binding, unit_id: randomUUID() }])
      expect(() => reservation.settle(pending, invalid, saved, randomUUID())).toThrow();
    for (const current of [{ ...pending, task: { ...pending.task, version: pending.task.version + 1 } },
      { ...pending, device: { ...pending.device, version: pending.device.version + 1 } }])
      expect(() => reservation.settle(current, binding, saved, randomUUID())).toThrow();
    expect(reservation.reservation).toEqual(before);
    expect(pending.device.value.liquid_path.knowledge).toBe(StateCertainty.Unknown);
    expect(segmentParent(pending)).toMatchObject({ used_steps: "0", reserved_steps: selectedSteps(input).toString(),
      active_segment: { phase: ActiveSegmentPhase.Reserved } });
  });
});
