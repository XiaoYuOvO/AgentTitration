import { TransferLocationKind } from "../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { findUnique } from "../../domain/collections.js";
import { wholeStepsIn } from "../../domain/intake-volume.js";
import { nominalVolumeNl } from "../../domain/numeric.js";
import { TransferLocationError } from "../../domain/transfer-location.js";
import type { DropwiseInspectionContext } from "./dropwise-inspection-context.js";
import type { TitrationInspectionContext } from "./titration-inspection-context.js";

type InspectionResult =
  | { reason: PauseReason.DeviceUnknown | PauseReason.PreconditionFailed | PauseReason.SourceUnavailable }
  | { reason: null; wholeSteps: bigint };

export function inspectTransferResidue({ definition, device, action }: DropwiseInspectionContext | TitrationInspectionContext): InspectionResult {
  const path = device.value.liquid_path;
  if (path.knowledge !== StateCertainty.Known || device.value.unresolved_effects.length > 0) return { reason: PauseReason.DeviceUnknown };

  const contents = path.syringe_contents.value, volume = contents.volume_nl;
  const numerator = BigInt(volume.numerator);
  if (numerator > BigInt(definition.snapshot.actions.syringe_capacity_nl) * BigInt(volume.denominator)) return { reason: PauseReason.PreconditionFailed };

  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active
    && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  if (source?.kind !== SourceContainerKind.Grid) return { reason: PauseReason.SourceUnavailable };
  try {
    definition.resolvePosition({ kind: TransferLocationKind.Source, source_id: source.source_id, depth_z: action.source.depth_z });
    definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: action.target_tube });
  } catch (error) {
    if (error instanceof TransferLocationError) return { reason: PauseReason.PreconditionFailed };
    throw error;
  }
  if (numerator > 0n && (contents.source_id !== source.source_id || contents.batch_id !== source.batch_id)) return { reason: PauseReason.PreconditionFailed };
  return { reason: null, wholeSteps: wholeStepsIn(volume, nominalVolumeNl(1n, definition.snapshot.calibrations.SYRINGE)) };
}
