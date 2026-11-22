import { EntityKind } from "../../../../contracts/src/common.js";
import { CommunicationState, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { SimulationInventoryEntitySchema } from "../../../../contracts/src/inventory.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { LiquidPathInvalidationReason } from "../../../../contracts/src/liquid-path.js";
import { PhysicalBasis, StateCertainty } from "../../../../contracts/src/physical-state.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { SimulationDeviceEntitySchema } from "../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { SimulationLiquidOperation, SimulationLiquidResetDraftSchema } from "../../../../contracts/src/simulation-liquid-reset.js";
import type { SimulationLiquidResetDraft } from "../../../../contracts/src/simulation-liquid-reset.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";

export enum SimulationLiquidResetCode { InvalidState = "invalid_state", PreconditionFailed = "precondition_failed" }
export class SimulationLiquidResetError extends Error {
  constructor(readonly code: SimulationLiquidResetCode) { super(code); this.name = "SimulationLiquidResetError"; }
}
export type SimulationLiquidResetInput = Readonly<{ device: SimulationDeviceEntity; inventories: readonly SimulationInventoryEntity[]; unfinished_task_ids: readonly string[];
  commit_id: string; reset_event_id: string; operation_id: string; service_instance_id: string; communication_generation: string }>;
const validDevice = createValidator(SimulationDeviceEntitySchema), validInventory = createValidator(SimulationInventoryEntitySchema), validDraft = createValidator(SimulationLiquidResetDraftSchema);
function check(condition: boolean, code = SimulationLiquidResetCode.PreconditionFailed): asserts condition { if (!condition) throw new SimulationLiquidResetError(code); }
function next(value: number) { check(Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER, SimulationLiquidResetCode.InvalidState); return value + 1; }
function readyPump(current: SimulationDeviceEntity["value"]) {
  const pump = current.resources.SYRINGE;
  check(current.capabilities.SYRINGE.knowledge === StateCertainty.Known && current.capabilities.SYRINGE.value && pump.resource_version !== null
    && pump.reference.knowledge === StateCertainty.Known && pump.reference.value === ReferenceKind.Manual
    && pump.position.knowledge === StateCertainty.Known && pump.position.value === 0 && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value);
}
function requireIdleSimulation(current: SimulationDeviceEntity["value"], generation: string): void {
  check(current.mock && current.device_mode === DeviceMode.Simulated && !current.hardware_verified && current.comm_state === CommunicationState.Synced
    && current.communication_generation === generation && current.mode === MotionMode.Idle);
}
export function readySimulationLiquidPath(input: Pick<SimulationLiquidResetInput, "device" | "inventories" | "communication_generation" | "unfinished_task_ids">) {
  check(validDevice(input.device).valid && input.inventories.every(entry => validInventory(entry).valid), SimulationLiquidResetCode.InvalidState);
  const current = input.device.value, path = current.liquid_path;
  requireIdleSimulation(current, input.communication_generation);
  check(current.armed.knowledge === StateCertainty.Known && current.armed.value && current.unresolved_effects.length === 0 && input.unfinished_task_ids.length === 0);
  readyPump(current);
  check(path.valve.valve_version !== null && path.valve.output_us.knowledge === StateCertainty.Known);
  check(input.inventories.every(entry => entry.value.reserved.numerator === "0" && entry.value.unresolved_effects.length === 0));
  return { valve_version: path.valve.valve_version, output_us: path.valve.output_us };
}
export function prepareSimulationLiquidReset(source: SimulationLiquidResetInput): SimulationLiquidResetDraft {
  const input = immutableCopy(source), valve = readySimulationLiquidPath(input);
  const { device } = input, current = device.value, previous = current.liquid_path, version = next(current.device_state_version);
  const replacement: SimulationDeviceEntity = { ...device, version: next(device.version), value: { ...current, device_state_version: version,
    liquid_path: { ...previous, version: next(previous.version), knowledge: StateCertainty.Known, valve,
      syringe_contents: { knowledge: StateCertainty.Known, value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null },
        basis: PhysicalBasis.SimulationDeclared, evidence_ids: [input.reset_event_id], device_state_version: version, candidate: null, unknown_reason: null },
      last_source: null, last_completed_action: null, skip_basis: null,
      invalidated_by: { operation_id: input.operation_id, event_id: input.reset_event_id, reason: LiquidPathInvalidationReason.ExternalOperation }, evidence_ids: [input.reset_event_id] } } };
  const checked = validDraft({ event_type: JournalEventType.SimulationLiquidReset, commit_id: input.commit_id,
    correlation: { operation_id: input.operation_id, communication_generation: input.communication_generation }, input_event_ids: [], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: device.version, replacement }], payload: {
      operation: SimulationLiquidOperation.ResetLiquidPath, mock: true, device_id: device.entity_id, service_instance_id: input.service_instance_id,
      communication_generation: input.communication_generation, reset_event_id: input.reset_event_id } });
  check(checked.valid, SimulationLiquidResetCode.InvalidState); return immutableCopy(checked.value);
}
