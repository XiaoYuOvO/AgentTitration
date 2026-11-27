import { MAX_MOTOR_SPEED, MIN_RUNNING_SPEED } from "../../../contracts/src/device.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import { positiveDecimalRatio } from "./numeric-primitives.js";

type SyringeCalibration = SimulationSnapshot["calibrations"]["SYRINGE"];

function mechanicalScale(calibration: SyringeCalibration) {
  const motor = calibration.motor ?? { step_angle_deg: 1.8, microsteps: 32 };
  const angle = positiveDecimalRatio(motor.step_angle_deg);
  return { numerator: BigInt(motor.microsteps) * BigInt(angle.denominator), denominator: BigInt(angle.numerator) };
}

function flowRatio(calibration: SyringeCalibration) {
  const pulses = calibration.steps_per_sec_per_raw ?? mechanicalScale(calibration);
  return {
    numerator: BigInt(pulses.numerator) * BigInt(calibration.reference_nl) * 60n,
    denominator: BigInt(pulses.denominator) * BigInt(calibration.reference_steps) * 1_000_000n,
  };
}

export function flowPerDegreePerSecond(calibration: SyringeCalibration): number {
  const flow = flowRatio(calibration);
  return Number(flow.numerator) / Number(flow.denominator);
}

export function visionSyringeSpeed(snapshot: SimulationSnapshot, targetFlow?: number): number | null {
  const profile = snapshot.resource_profiles.SYRINGE;
  const lower = Math.max(MIN_RUNNING_SPEED, profile.min_speed), upper = Math.min(MAX_MOTOR_SPEED, profile.max_speed);
  const flow = flowRatio(snapshot.calibrations.SYRINGE);
  const factor = Number(flow.numerator) / Number(flow.denominator);
  if (lower > upper || !Number.isFinite(factor * upper) || factor <= 0) return null;
  let requested = profile.speed_raw;
  if (targetFlow !== undefined) {
    const target = positiveDecimalRatio(targetFlow);
    const numerator = BigInt(target.numerator) * flow.denominator;
    const denominator = BigInt(target.denominator) * flow.numerator;
    requested = Number((numerator + denominator / 2n) / denominator);
  }
  return Math.max(lower, Math.min(requested, upper));
}
