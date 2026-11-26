import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { Board, DeviceResource, NativeOperation, type NativeCommandDescription } from "../../../contracts/src/device.js";
import { CommunicationState, CounterSource, Effect, EnableStatus, EvidenceBasis, MotionMode, ReferenceKind, TerminalCode,
  type NativeResult } from "../../../contracts/src/device-results.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import { ValveSetting } from "../../../contracts/src/workbench-calibration.js";
import { createInitialRuntimeBundle } from "../../src/infrastructure/runtime/initial-runtime-bundle.js";
import { moveCalibration } from "../../src/infrastructure/runtime/runtime-calibration-motion.js";
import { createInitialSimulationDevice } from "../../src/infrastructure/simulation/initial-device.js";

it.each([
  { mode: MotionMode.Idle, enabled: true, preparation: [] },
  { mode: MotionMode.Unarmed, enabled: true, preparation: [NativeOperation.Arm] },
  { mode: MotionMode.Unarmed, enabled: false, preparation: [NativeOperation.Enable, NativeOperation.Arm] },
])("校准阀位遵守 $mode 状态下的板端使能和运动许可", async ({ mode, enabled, preparation }) => {
  const { snapshot } = createInitialRuntimeBundle();
  const base = createInitialSimulationDevice(randomUUID()).value;
  const generation = randomUUID();
  const confirmed = (value: boolean) => ({ value, knowledge: StateCertainty.Known as const, basis: PhysicalBasis.CommandDerived,
    evidence_ids: [randomUUID()], device_state_version: base.device_state_version, candidate: null, unknown_reason: null });
  const current = {
    ...base,
    comm_state: CommunicationState.Synced,
    mode,
    armed: confirmed(mode === MotionMode.Idle),
    protocol_state_version: 7,
    communication_generation: generation,
    capabilities: { ...base.capabilities, VALVE: confirmed(true) },
    ...(enabled && { board_enables: { [Board.B1]: { generation, event_id: randomUUID() } } }),
  };
  const calls: NativeCommandDescription[] = [];
  const ok = { reason: "NONE", result_code: TerminalCode.Ok as const };
  const move = await moveCalibration({
    async execute(command): Promise<NativeResult> {
      calls.push(command);
      switch (command.operation) {
        case NativeOperation.State:
          return { ...ok, operation: command.operation, effect: Effect.None, basis: EvidenceBasis.Software,
            payload: { state_version: 7, resource_version: 4, ref_kind: ReferenceKind.None, estimated_steps: null, board_steps: null,
              board_source: CounterSource.Unknown, output_us: null, busy: false, age_ms: 0, fault_code: "NONE" } };
        case NativeOperation.Enable:
          expect(command.params.board).toBe(Board.B2);
          return { ...ok, operation: command.operation, effect: Effect.Full, basis: EvidenceBasis.Board,
            payload: { board: Board.B2, state_version: ++current.protocol_state_version, enable_status: EnableStatus.Confirmed } };
        case NativeOperation.Arm:
          current.mode = MotionMode.Idle;
          current.armed.value = true;
          return { ...ok, operation: command.operation, effect: Effect.Full, basis: EvidenceBasis.Software,
            payload: { state_version: ++current.protocol_state_version, mode: MotionMode.Idle } };
        case NativeOperation.Valve:
          return { ...ok, operation: command.operation, effect: Effect.Full, basis: EvidenceBasis.Output,
            payload: { valve_version: 5, applied_us: command.params.pulse_width_us, settle_elapsed_ms: command.params.settle_ms } };
        default:
          throw new Error(`Unexpected command ${command.operation}`);
      }
    },
  }, () => current, { valve: ValveSetting.Intake, expected_device_state_version: current.device_state_version }, snapshot, {});
  expect(calls.map(({ operation }) => operation)).toEqual([NativeOperation.State, ...preparation, NativeOperation.Valve]);
  expect(calls[0]).toMatchObject({ params: { resource: DeviceResource.Valve } });
  expect(calls.at(-1)).toMatchObject({ params: { valve_version: 4 } });
  expect(move).toMatchObject({ executed_steps: null, pulse_width_us: snapshot.actions.standalone_clean.intake_us });
});
