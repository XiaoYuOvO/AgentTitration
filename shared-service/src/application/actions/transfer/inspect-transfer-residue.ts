import { transferSourcePosition } from "../../../domain/transfer-location.js";
import { TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { SourceContainerKind } from "../../../../../contracts/src/sources.js";
import { PauseReason } from "../../../../../contracts/src/task-state.js";
import { findUnique } from "../../../domain/collections.js";
import { wholeStepsIn } from "../../../domain/intake-volume.js";
import { nominalVolumeNl } from "../../../domain/numeric.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";
import type { Source } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";

type InspectionResult =
  | { reason: PauseReason.DeviceUnknown | PauseReason.PreconditionFailed | PauseReason.SourceUnavailable }
  | { reason: null; wholeSteps: bigint };

type InspectionInput = Readonly<{
  definition: ValidatedTaskDefinition; device: SimulationDeviceEntity; action: Readonly<{ source: Source; target_tube: number }>;
}>;
function sourceAt(definition: InspectionInput["definition"], action: InspectionInput["action"]) {
  return findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active
    && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
}
function positionsAvailable(definition: InspectionInput["definition"], action: InspectionInput["action"], source_id: string): boolean {
  try {
    definition.resolvePosition(transferSourcePosition(source_id, action.source));
    definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: action.target_tube });
    return true;
  } catch (error) {
    if (error instanceof TransferLocationError) return false;
    throw error;
  }
}
export function inspectTransferResidue({ definition, device, action }: InspectionInput): InspectionResult {
  const path = device.value.liquid_path;
  if (path.knowledge !== StateCertainty.Known || device.value.unresolved_effects.length > 0) return { reason: PauseReason.DeviceUnknown };

  const contents = path.syringe_contents.value, volume = contents.volume_nl;
  const numerator = BigInt(volume.numerator);
  if (numerator > BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(volume.denominator)) return { reason: PauseReason.PreconditionFailed };

  const source = sourceAt(definition, action);
  if (source?.kind !== SourceContainerKind.Grid) return { reason: PauseReason.SourceUnavailable };
  if (!positionsAvailable(definition, action, source.source_id)) return { reason: PauseReason.PreconditionFailed };
  const matchingBatch = contents.source_id === source.source_id && contents.batch_id === source.batch_id;
  if (numerator > 0n && !matchingBatch) return { reason: PauseReason.PreconditionFailed };
  return { reason: null, wholeSteps: wholeStepsIn(volume, nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE)) };
}
