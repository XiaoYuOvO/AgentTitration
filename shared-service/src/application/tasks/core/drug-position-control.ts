import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../../../contracts/src/device.js";

export function activeDrugPosition(operation: NativeOperation, stage: TransferStage, positioning: boolean, liftingAfter: boolean): boolean {
  if (operation === NativeOperation.MoveXy) return positioning && stage === TransferStage.Move;
  if (operation !== NativeOperation.MoveZ) return false;
  return positioning && (stage === TransferStage.Lift || stage === TransferStage.Lower) || liftingAfter && stage === TransferStage.LiftAfter;
}

export function isPausableTransferStage(transfer: TransferProgress): boolean {
  return transfer.stage === TransferStage.Move || transfer.stage === TransferStage.Lower || transfer.stage === TransferStage.Valve;
}
