import { NumericErrorCode } from "./numeric-primitives.js";
import type { Calibration } from "../../../contracts/src/simulation.js";
import type { ExactRational } from "./numeric.js";
import { nominalVolumeNl } from "./numeric.js";
import { NumericError, calibrationRatio, ceilDivideNonNegative } from "./numeric-primitives.js";

export type ExecutableDoseLimit = Readonly<{
  available_steps: bigint;
  nominal_volume_nl: ExactRational;
  suggested_volume_nl: bigint | null;
}>;

export function remainingBudgetSteps(
  budgetNl: bigint, usedSteps: bigint, reservedSteps: bigint, calibration: Readonly<Calibration>,
): bigint {
  if (budgetNl < 0n) throw new NumericError(NumericErrorCode.NegativeValue, "预算必须非负。");
  if (usedSteps < 0n || reservedSteps < 0n) throw new NumericError(NumericErrorCode.InvalidSteps, "已用和预留脉冲必须非负。");
  const [referenceNl, referenceSteps] = calibrationRatio(calibration);
  return budgetNl * referenceSteps / referenceNl - usedSteps - reservedSteps;
}

export function executableAllowance(stepLimit: bigint, calibration: Readonly<Calibration>): ExecutableDoseLimit {
  if (stepLimit < 0n) throw new NumericError(NumericErrorCode.InvalidSteps, "可执行脉冲上限必须非负。");
  const [referenceNl, referenceSteps] = calibrationRatio(calibration);
  const upperNl = ceilDivideNonNegative((stepLimit + 1n) * referenceNl, referenceSteps) - 1n;
  const availableSteps = upperNl * referenceSteps / referenceNl;
  return {
    available_steps: availableSteps,
    nominal_volume_nl: nominalVolumeNl(availableSteps, calibration),
    suggested_volume_nl: availableSteps === 0n ? null : ceilDivideNonNegative(availableSteps * referenceNl, referenceSteps),
  };
}
