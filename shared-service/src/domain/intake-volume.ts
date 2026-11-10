import type { NonNegativeRationalValue } from "../../../contracts/src/inventory.js";
import { AxisDirection } from "../../../contracts/src/simulation-snapshot.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { adjustVolumeNl } from "./numeric.js";

export type IntakeSelectionInput = Readonly<{
  remaining_steps: bigint; contents: NonNegativeRationalValue; capacity_nl: string;
  inventory_remaining: NonNegativeRationalValue; inventory_reserved: NonNegativeRationalValue; one_step: NonNegativeRationalValue;
  profile: SimulationSnapshot["resource_profiles"]["SYRINGE"]; position: number;
}>;
export function wholeStepsIn(volume: NonNegativeRationalValue, one: NonNegativeRationalValue): bigint {
  return BigInt(volume.numerator) * BigInt(one.denominator) / (BigInt(volume.denominator) * BigInt(one.numerator));
}
export function selectIntakeSteps(input: IntakeSelectionInput): bigint | null {
  const capacity = adjustVolumeNl({ numerator: input.capacity_nl, denominator: "1" }, input.contents, -1);
  const available = adjustVolumeNl(input.inventory_remaining, input.inventory_reserved, -1);
  if (capacity === null || available === null) return null;
  const { profile, position, one_step } = input;
  const stroke = profile.direction === AxisDirection.Positive ? BigInt(profile.max_position) - BigInt(position) : BigInt(position) - BigInt(profile.min_position);
  const selected = [input.remaining_steps, wholeStepsIn(capacity, one_step), wholeStepsIn(available, one_step), BigInt(profile.max_delta), stroke,
    profile.direction === AxisDirection.Positive ? 2147483647n : 2147483648n].reduce((left, right) => left < right ? left : right);
  return selected > 0n ? selected : null;
}
