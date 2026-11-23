import {
  chargedPumpInventory, requirePumpSettlement, projectSyringeSuccess, type SyringePumpUnit,
  type SyringeIntakeCurrent, type SyringeIntakeTransition, type PumpDispatchBinding, type SavedPumpObservation,
} from "../../primitives/index.js";
import { LiquidPathInvalidationReason } from "../../../../../../contracts/src/liquid-path.js";
import { PhysicalBasis } from "../../../../../../contracts/src/physical-state.js";
import { requirePump as check } from "../../../actions/transfer/index.js";
import type { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import type { SimulationDeviceEntity } from "../../../../../../contracts/src/simulation-device.js";
import type { CleanIntakePrepared } from "./clean-intake-preparation.js";

type IntakeFacts = Pick<CleanIntakePrepared, "path" | "inventory" | "amount" | "remaining_after"> & Readonly<{ source: Pick<CleanIntakePrepared["source"], "source_id" | "batch_id"> }>;
type IntakeContext = Readonly<{ configuration: { readonly before_dispense_wait_ms: number }; before: { readonly device: SimulationDeviceEntity; readonly definition: ValidatedTaskDefinition } }>;

export function settleCleanIntake(context: IntakeContext, facts: IntakeFacts, reservation: SyringeIntakeTransition, unit: SyringePumpUnit,
  current: SyringeIntakeCurrent, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string) {
  const status = requirePumpSettlement(reservation.changes, current, commit_id);
  const { before } = context, { path, source } = facts;
  const projected = projectSyringeSuccess(before.device, current.device, unit, binding, saved, commit_id);
  const version = projected.device.value.device_state_version, liquidVersion = projected.device.value.liquid_path.version, event_id = projected.evidence.event_id;
  const device = { ...projected.device, value: { ...projected.device.value, liquid_path: { ...path, version: liquidVersion,
    syringe_contents: { ...path.syringe_contents, value: { volume_nl: facts.amount, source_id: source.source_id, batch_id: source.batch_id },
      basis: PhysicalBasis.CommandDerived, evidence_ids: [...new Set([...path.syringe_contents.evidence_ids, event_id])], device_state_version: version },
    last_source: { source_id: source.source_id, batch_id: source.batch_id, layout_id: before.definition.snapshot.layout.layout_id, layout_version: before.definition.snapshot.layout.version },
    skip_basis: null, invalidated_by: { operation_id: unit.operation_id, event_id, reason: LiquidPathInvalidationReason.SourceChanged },
    evidence_ids: [...new Set([...path.evidence_ids, event_id])] } } };
  const inventory = chargedPumpInventory(current.inventory, facts.inventory, facts, version, event_id);
  const deadline = current.now_ms + context.configuration.before_dispense_wait_ms, date = new Date(deadline);
  check(Number.isSafeInteger(deadline) && Number.isFinite(date.getTime()));
  return { status, device, inventory, event_id, deadline_at: date.toISOString() };
}
