import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { EntityKind, Uuid } from "../../../../../contracts/src/common.js";
import type { SimulationEntityChange } from "../../../../../contracts/src/simulation-commit.js";
import { SimulationTaskEntitySchema } from "../../../../../contracts/src/simulation-task.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { RefillRequestPhase, RefillStage } from "../../../../../contracts/src/titration-progress.js";
import type { TitrationSegmentRequest } from "../../../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { VisionBinding } from "../../../../../contracts/src/vision-session.js";
import { immutableCopy } from "../../../domain/collections.js";
import { needleTransferValve } from "../../../domain/needle-transfer-valve.js";
import { selectIntakeSteps, wholeStepsIn } from "../../../domain/intake-volume.js";
import { adjustVolumeNl, nominalVolumeNl } from "../../../domain/numeric.js";
import { atDispenseTarget, intakeDependencyVersions } from "../../actions/transfer/index.js";
import { requireTitrationIntake as check, nextTitrationIntakeVersion as next, TitrationIntakeErrorCode as Code,
  requireTitrationIntakeDevice, requireTitrationIntakePump, titrationIntakeSource, titrationIntakeInventory,
  titrationIntakeTarget, titrationIntakeTimestamp } from "./titration-intake-context.js";
import type { TitrationIntakeInput } from "./titration-intake-context.js";
import { TitrationSegmentRequestContext } from "./titration-segment-context.js";
import type { TitrationSegmentRequestInput } from "./titration-segment-context.js";

export enum TitrationRefillOperation { Prepare = "prepare" }
export type TitrationRefillInput = TitrationSegmentRequestInput & Pick<TitrationIntakeInput, "inventories">;
export type TitrationRefillPreparation = Readonly<{ operation: TitrationRefillOperation.Prepare; segment_accepted: false;
  request: TitrationSegmentRequest; binding: VisionBinding; window_commit_id: string; device_id: string; expected_device_version: number;
  inventory_id: string; expected_inventory_version: number; now_ms: number;
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>] }>;
const validId = createValidator(Uuid), validTask = createValidator(SimulationTaskEntitySchema);
export function refillSelection(input: TitrationRefillInput, context: TitrationSegmentRequestContext) {
  const { definition, device, path, action } = context, source = titrationIntakeSource(definition, action);
  requireTitrationIntakeDevice(device); const position = requireTitrationIntakePump(device, definition), valve = needleTransferValve(definition.snapshot.actions);
  check(valve !== undefined && path.valve.valve_version !== null && path.valve.output_us.knowledge === StateCertainty.Known
    && path.valve.output_us.value === valve.dispense_us, Code.PreconditionFailed);
  check(atDispenseTarget(device, definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: action.target_tube })), Code.PreconditionFailed);
  const inventory = titrationIntakeInventory(input, source); titrationIntakeTarget(definition, source, action);
  const calibration = definition.snapshot.calibrations.SYRINGE, one_step = nominalVolumeNl(1n, calibration), capacity_nl = definition.snapshot.actions.syringe_capacity_nl;
  const selected = selectIntakeSteps({ remaining_steps: wholeStepsIn({ numerator: capacity_nl, denominator: "1" }, one_step),
    contents: path.syringe_contents.value.volume_nl, capacity_nl, inventory_remaining: inventory.value.remaining, inventory_reserved: inventory.value.reserved,
    one_step, profile: definition.snapshot.resource_profiles.SYRINGE, position });
  check(selected !== null, Code.PreconditionFailed);
  const replenished = adjustVolumeNl(path.syringe_contents.value.volume_nl, nominalVolumeNl(selected, calibration), 1);
  check(replenished !== null && adjustVolumeNl(replenished, nominalVolumeNl(context.steps, calibration), -1) !== null, Code.PreconditionFailed);
  return { source, inventory, selected };
}
export function prepareTitrationRefill(input: TitrationRefillInput, transfer_node_id: string): TitrationRefillPreparation {
  const context = TitrationSegmentRequestContext.create(input), { task, device, progress: actionProgress, definition } = context;
  check(context.remaining === null);
  check(validId(transfer_node_id).valid && transfer_node_id !== actionProgress.node_id && transfer_node_id !== actionProgress.transfer_progress?.node_id, Code.InvalidIdentity);
  const { source, inventory, selected } = refillSelection(input, context), calibration = definition.snapshot.calibrations.SYRINGE;
  const dependencies = intakeDependencyVersions(device, [{ source_id: source.source_id, batch_id: source.batch_id, source_version: source.version,
    inventory_id: inventory.entity_id, inventory_version: inventory.version }]);
  const request = context.input.request, progress = { ...actionProgress, stage: TitrationStage.Refill, dose_epoch: null, node_index: next(actionProgress.node_index),
    refill_stage: RefillStage.Lift, refill_request: { request_id: request.request_id, logical_operation_id: request.logical_operation_id,
      dose_epoch: request.dose_epoch, phase: RefillRequestPhase.Refilling }, dependency_versions: dependencies,
    transfer_progress: { stage: TransferStage.Lift, direction: TransferDirection.Aspirate, location: { kind: TransferLocationKind.Source, source_id: source.source_id },
      selected_steps: selected.toString(), confirmed_steps: "0", source_id: source.source_id, batch_id: source.batch_id,
      calibration_id: calibration.calibration_id, calibration_version: calibration.version, node_id: transfer_node_id, pending_unit_id: null } };
  const updated = { ...task, version: next(task.version), value: { ...task.value, task_version: next(task.value.task_version), progress_seq: next(task.value.progress_seq),
    updated_at: titrationIntakeTimestamp(task, input.now_ms), progress } };
  const checked = validTask(updated); check(checked.valid);
  return immutableCopy({ operation: TitrationRefillOperation.Prepare, segment_accepted: false, request, binding: context.input.window.commit.payload.binding,
    window_commit_id: context.input.window.commit.commit_id, device_id: device.entity_id, expected_device_version: device.version,
    inventory_id: inventory.entity_id, expected_inventory_version: inventory.version, now_ms: input.now_ms,
    changes: [{ entity_kind: EntityKind.Task, entity_id: task.entity_id, expected_version: task.version, replacement: checked.value }] });
}
