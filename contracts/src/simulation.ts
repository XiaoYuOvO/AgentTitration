import { ReferenceKind } from "./device-results.js";
export enum DeviceMode {
  Simulated = "simulated",
  PicoDiagnostic = "pico_diagnostic",
  PicoBench = "pico_bench",
  PicoField = "pico_field",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveDecimalInteger, PositiveInteger, SchemaVersion, Uuid } from "./common.js";
import { MAX_MOTOR_SPEED, ProtocolVersion, ReferenceResourceSchema, Steps } from "./device.js";

export const CalibrationSchema = Type.Object({
  calibration_id: Uuid,
  version: PositiveInteger,
  reference_nl: PositiveDecimalInteger,
  reference_steps: PositiveDecimalInteger,
  basis: Type.String({ minLength: 1, maxLength: 256 }),
  motor: Type.Optional(Type.Object({ step_angle_deg: Type.Number({ exclusiveMinimum: 0, maximum: 360 }), microsteps: PositiveInteger }, { additionalProperties: false })),
  steps_per_sec_per_raw: Type.Optional(Type.Object({
    numerator: PositiveDecimalInteger,
    denominator: PositiveDecimalInteger,
  }, { additionalProperties: false })),
}, { additionalProperties: false });
const ResourceProfileSchema = Type.Object({
  min_position: Steps, max_position: Steps, max_delta: PositiveInteger,
  min_speed: NonNegativeInteger, max_speed: NonNegativeInteger,
  initial_steps: Type.Union([Steps, Type.Null()]),
  ref_kind: Type.Union([Type.Literal(ReferenceKind.Manual), Type.Literal(ReferenceKind.None)]),
}, { additionalProperties: false });
export const SimulationProfileSchema = Type.Object({
  schema_version: SchemaVersion,
  profile_version: ProtocolVersion,
  firmware_version: Type.String({ minLength: 1, maxLength: 256 }),
  device_mode: Type.Literal(DeviceMode.Simulated),
  hardware_verified: Type.Literal(false),
  protocol: Type.Object({
    max_frame_bytes: PositiveInteger,
    rx_buffer_bytes: PositiveInteger,
    tx_queue_bytes: PositiveInteger,
    tx_queue_frames: PositiveInteger,
    rx_step_bytes: PositiveInteger,
    tx_step_bytes: PositiveInteger,
    registered_timeout_ms: PositiveInteger,
    sync_timeout_ms: PositiveInteger,
    board_transaction_timeout_ms: PositiveInteger,
    stop_timeout_ms: PositiveInteger,
    output_stall_timeout_ms: PositiveInteger,
    heartbeat_interval_ms: PositiveInteger,
    heartbeat_timeout_ms: PositiveInteger,
    max_operation_ms: PositiveInteger,
    ordinary_queue_limit: PositiveInteger,
    control_queue_limit: PositiveInteger,
    diagnostic_queue_limit: PositiveInteger,
    reserved_request_ids: PositiveInteger,
  }, { additionalProperties: false }),
  timing: Type.Object({
    board_accept_ms: NonNegativeInteger,
    operation_duration_ms: PositiveInteger,
    long_operation_duration_ms: PositiveInteger,
    b1_stop_ms: NonNegativeInteger,
    b2_stop_ms: NonNegativeInteger,
  }, { additionalProperties: false }),
  resources: Type.Record(ReferenceResourceSchema, ResourceProfileSchema, { additionalProperties: false }),
  valve: Type.Object({
    min_us: NonNegativeInteger,
    max_us: PositiveInteger,
    intake_us: NonNegativeInteger,
    dispense_us: NonNegativeInteger,
    initial_output_us: Type.Union([NonNegativeInteger, Type.Null()]),
  }, { additionalProperties: false }),
  initial_stop_confirmed: Type.Boolean(),
  known_home_groups: Type.Array(Type.String({ minLength: 1, maxLength: 256 })),
}, { additionalProperties: false });
export type Calibration = Static<typeof CalibrationSchema>;
export type SimulationProfile = Static<typeof SimulationProfileSchema>;

const axis = {
  min_position: -1_000_000, max_position: 1_000_000, max_delta: 1_000_000,
  min_speed: 1, max_speed: MAX_MOTOR_SPEED, initial_steps: 0, ref_kind: ReferenceKind.Manual as const,
};
const defaultProfile: SimulationProfile = {
  schema_version: 1, profile_version: 1, firmware_version: "at-sim.1",
  device_mode: DeviceMode.Simulated, hardware_verified: false,
  protocol: {
    max_frame_bytes: 4_096, rx_buffer_bytes: 8_192, tx_queue_bytes: 32_768,
    tx_queue_frames: 64, rx_step_bytes: 512, tx_step_bytes: 512,
    registered_timeout_ms: 250, sync_timeout_ms: 1_000, board_transaction_timeout_ms: 500,
    stop_timeout_ms: 1_000, output_stall_timeout_ms: 1_000,
    heartbeat_interval_ms: 500, heartbeat_timeout_ms: 3_000, max_operation_ms: 60_000,
    ordinary_queue_limit: 128, control_queue_limit: 16, diagnostic_queue_limit: 16,
    reserved_request_ids: 1_024,
  },
  timing: { board_accept_ms: 1, operation_duration_ms: 100, long_operation_duration_ms: 1_000, b1_stop_ms: 20, b2_stop_ms: 30 },
  resources: {
    X: { ...axis }, Y: { ...axis }, Z: { ...axis }, CAMERA: { ...axis }, RACK: { ...axis },
    SYRINGE: { ...axis, min_position: 0, max_position: 200_000, max_delta: 200_000 },
    WATER: { ...axis, min_position: -1_000_000_000, max_position: 1_000_000_000 },
    UV: { ...axis, min_position: -1_000_000_000, max_position: 1_000_000_000 },
  },
  valve: { min_us: 500, max_us: 2_500, intake_us: 500, dispense_us: 1_500, initial_output_us: null },
  initial_stop_confirmed: true,
  known_home_groups: [],
};
export function createSimulationProfile(): SimulationProfile {
  return structuredClone(defaultProfile);
}
