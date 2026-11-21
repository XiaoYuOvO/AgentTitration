import { WaterStage } from "../../../contracts/src/action-progress.js";
import type { WaterProgress } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { CommunicationState, CounterSource, Effect, EvidenceBasis, MotionMode, ReferenceKind, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import type { PositionDispatchBinding, SavedPositionObservation } from "../../src/application/tasks/transfer/water-position-transition.js";
import type { PositionUnit } from "../../src/application/tasks/primitives/position-transition-support.js";
import { createActionContext, fixtureId } from "./action-context.js";

export const waterPositionExecution = { unit_id: fixtureId(301), operation_id: fixtureId(302), pause_id: fixtureId(303) };
export const waterPositionBinding: PositionDispatchBinding = { ...waterPositionExecution, service_instance_id: fixtureId(900), communication_generation: fixtureId(901), pico_request_id: 7 };
export function createWaterPositionContext(stage = TransferStage.Lift): ActionContext {
  const base = createActionContext();
  const known = <const T>(value: T) => ({ knowledge: StateCertainty.Known, value, basis: PhysicalBasis.OperatorDeclared,
    evidence_ids: [fixtureId(205)], device_state_version: 1, candidate: null, unknown_reason: null } as const);
  const axis = (value: number) => ({ resource_version: 2, reference: known(ReferenceKind.Manual), position: known(value),
    board_position: known(value), counter_source: CounterSource.Command, stopped: known(true) });
  const progress: WaterProgress = { schema_version: 1, action: ActionType.Water, action_id: fixtureId(201), action_index: 0,
    node_id: fixtureId(202), node_index: 5, pending_unit_id: null, completed: false,
    stage: stage === TransferStage.LiftAfter ? WaterStage.Dispense : WaterStage.Target,
    total_steps: "100", delivered_steps: "0", batch_steps: "100", batch_index: 0,
    dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null, valve_version: null, liquid_path_version: null, sources: [] },
    transfer_progress: { stage, direction: TransferDirection.Dispense, location: { kind: TransferLocationKind.Target, tube_id: 0 },
      selected_steps: "100", confirmed_steps: stage === TransferStage.LiftAfter ? "100" : "0", source_id: fixtureId(43), batch_id: null,
      calibration_id: fixtureId(71), calibration_version: 1, node_id: fixtureId(210), pending_unit_id: null } };
  return { ...base, execution_identity: waterPositionExecution,
    task: { ...base.task, value: { ...base.task.value, plan: { move_list: [{ action: ActionType.Water, volume_ml: 0.0025, target_tube: 0 }], initial_volumes_ml: {} },
      progress, budgets: [{ action_id: fixtureId(201), action_index: 0, budget_nl: "2500", used_steps: "0", reserved_steps: "100",
        calibration_id: fixtureId(71), calibration_version: 1 }] } },
    device: { ...base.device, value: { ...base.device.value, comm_state: CommunicationState.Synced, communication_generation: waterPositionBinding.communication_generation,
      protocol_state_version: 8, platform_version: 4, mode: MotionMode.Idle, armed: known(true),
      resources: { ...base.device.value.resources, X: axis(10), Y: axis(-20), Z: axis(stage === TransferStage.Move || stage === TransferStage.Lower ? 0 : 100) },
      liquid_path: { version: 7, knowledge: StateCertainty.Known,
        syringe_contents: known({ volume_nl: { numerator: "2500", denominator: "1" }, source_id: fixtureId(43), batch_id: null }),
        valve: { valve_version: 2, output_us: known(1500) },
        last_source: { source_id: fixtureId(43), batch_id: null, layout_id: base.task.value.snapshot.layout.layout_id, layout_version: 1 },
        last_completed_action: { action: ActionType.Water, action_id: fixtureId(999), event_id: fixtureId(205) },
        skip_basis: { kind: CleanSkipBasisKind.WaterCompleted, liquid_path_version: 7, evidence_ids: [fixtureId(205)], source_id: null, batch_id: null, action: ActionType.Water },
        invalidated_by: null, evidence_ids: [fixtureId(205)] },
      capabilities: { ...base.device.value.capabilities, X: known(true), Y: known(true), Z: known(true), PLATFORM: known(true) } } } };
}
export function createWaterPositionObservation(reservation: Readonly<{ unit: Pick<PositionUnit, "command"> }>): SavedPositionObservation {
  const command = reservation.unit.command, head = { result_code: TerminalCode.Ok, effect: Effect.Full, basis: EvidenceBasis.Software, reason: "NONE" } as const;
  if (command.operation === NativeOperation.RackMove) throw new Error("Water fixture requires MXY/MZ.");
  const result = command.operation === NativeOperation.MoveZ
    ? { ...head, operation: NativeOperation.MoveZ, payload: { resource_version: 4, requested_steps: command.params.dz, sent_steps: command.params.dz, board_delta: command.params.dz } } as const
    : { ...head, operation: NativeOperation.MoveXy, payload: { platform_version: 6, dx_requested: command.params.dx, dx_sent: command.params.dx,
      dy_requested: command.params.dy, dy_sent: command.params.dy, xl_board_delta: command.params.dx, xr_board_delta: command.params.dx, y_board_delta: command.params.dy } } as const;
  return { receipt: { event_id: fixtureId(1001), record_seq: 7, record_hash: "a".repeat(64), segment_id: fixtureId(1002), storage_epoch: 1 },
    fact: { event_id: fixtureId(1001), operation_id: waterPositionExecution.operation_id, evidence_id: fixtureId(1003), fact_key: `${waterPositionExecution.operation_id}/terminal`,
      originating_service_instance_id: waterPositionBinding.service_instance_id, originating_communication_generation: waterPositionBinding.communication_generation,
      observed_communication_generation: waterPositionBinding.communication_generation, pico_request_id: waterPositionBinding.pico_request_id,
      observed_at: "1970-01-01T00:00:01.500Z", observation: { kind: ObservationKind.Terminal, result } } };
}
