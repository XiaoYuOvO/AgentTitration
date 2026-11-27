import { MAX_MOTOR_SPEED } from "../../../contracts/src/device.js";
import type { ResourceConfiguration } from "../../../contracts/src/simulation-snapshot.js";

type Limits = Pick<ResourceConfiguration, "min_position" | "max_position" | "max_delta" | "min_speed" | "max_speed" | "operation_timeout_ms">;

export function pumpDeltaInRange(profile: Limits, steps: bigint, delta: bigint): boolean {
  return steps <= BigInt(profile.max_delta) && delta >= -2147483648n && delta <= 2147483647n;
}

export function pumpPositionInRange(profile: Limits, position: number | bigint): boolean {
  return position >= profile.min_position && position <= profile.max_position;
}

export function pumpTimingInRange(profile: Limits, speed: number): boolean {
  return speed >= 1 && speed <= MAX_MOTOR_SPEED && speed >= profile.min_speed && speed <= profile.max_speed
    && profile.operation_timeout_ms >= 1 && profile.operation_timeout_ms <= 60000;
}
