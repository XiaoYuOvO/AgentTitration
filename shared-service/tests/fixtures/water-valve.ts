import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { positionDependencyVersions } from "../../src/application/actions/transfer-position.js";
import type { SavedValveObservation, ValveDispatchBinding } from "../../src/application/tasks/transfer/water-valve-transition.js";
import type { ValveUnit } from "../../src/application/tasks/primitives/valve-transition-support.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "./action-context.js";
import { createWaterPositionContext, waterPositionBinding } from "./water-position.js";

export const waterValveBinding: ValveDispatchBinding = waterPositionBinding;
export function createWaterValveContext(): ActionContext {
  const input = createWaterPositionContext(TransferStage.Valve), definition = ValidatedTaskDefinition.create(input.task), progress = input.task.value.progress;
  if (!definition || progress?.action !== ActionType.Water) throw new Error("Water definition unavailable.");
  const target = definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 });
  const at = (axis: typeof input.device.value.resources.Z, value: number) => {
    if (axis.position.knowledge !== StateCertainty.Known) throw new Error("Known axis required."); return { ...axis, position: { ...axis.position, value } };
  };
  const device = { ...input.device, value: { ...input.device.value, capabilities: { ...input.device.value.capabilities, VALVE: input.device.value.capabilities.X },
    resources: { ...input.device.value.resources, X: at(input.device.value.resources.X, target.x_steps),
      Y: at(input.device.value.resources.Y, target.y_steps), Z: at(input.device.value.resources.Z, target.z_steps) } } };
  return { ...input, device, task: { ...input.task, value: { ...input.task.value, progress: { ...progress, dependency_versions: positionDependencyVersions(device) } } } };
}
export function createWaterValveObservation(reservation: Readonly<{ unit: Pick<ValveUnit, "command" | "operation_id"> }>): SavedValveObservation {
  const command = reservation.unit.command;
  return { receipt: { event_id: fixtureId(1001), record_seq: 7, record_hash: "a".repeat(64), segment_id: fixtureId(1002), storage_epoch: 1 },
    fact: { event_id: fixtureId(1001), operation_id: reservation.unit.operation_id, evidence_id: fixtureId(1003), fact_key: `${reservation.unit.operation_id}/terminal`,
      originating_service_instance_id: waterValveBinding.service_instance_id, originating_communication_generation: waterValveBinding.communication_generation,
      observed_communication_generation: waterValveBinding.communication_generation, pico_request_id: waterValveBinding.pico_request_id,
      observed_at: "1970-01-01T00:00:01.500Z", observation: { kind: ObservationKind.Terminal,
        result: { operation: NativeOperation.Valve, result_code: TerminalCode.Ok, effect: Effect.Full, basis: EvidenceBasis.Output, reason: "NONE",
          payload: { valve_version: command.params.valve_version + 2, applied_us: command.params.pulse_width_us, settle_elapsed_ms: command.params.settle_ms } } } } };
}
