import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveDecimalInteger, PositiveInteger, SchemaVersion, Uuid } from "./common.js";
import { Board, DeviceResource, MotorSpeedSchema, ProtocolVersion, PumpSchema, ReferenceResourceSchema, Steps } from "./device.js";
import { CalibrationSchema } from "./simulation.js";
import { AxisDirection, ResourceConfigurationSchema, StandaloneCleanRoute } from "./simulation-snapshot.js";
import { VisionRecordingSchema } from "./vision-project.js";

export enum ConfigurationBasis { HistoricalCandidate = "historical_candidate", FieldAcceptance = "field_acceptance" }
export const INITIAL_RUNTIME_PATHS = Object.freeze({ config: "config/service.json", layout: "config/layout.json",
  catalog: "data/catalog.json", inventory: "data/inventory.json", simulation: "config/simulation.json", credentials: "credentials/access.json", artifacts: "artifacts/tasks" });
const nullableInteger = Type.Union([NonNegativeInteger, Type.Null()]);
const nullablePath = Type.Union([Type.String({ minLength: 1 }), Type.Null()]);
const args = Type.Array(Type.String());
const disabled = Type.Literal(false);
export const UnverifiedResourceConfigurationSchema = Type.Object({
  board: Type.Enum(Board), channels: Type.Array(Type.Integer({ minimum: 0, maximum: 4 }), { minItems: 1, maxItems: 2, uniqueItems: true }),
  direction: Type.Enum(AxisDirection), logic_to_steps: Type.Object({ numerator: PositiveDecimalInteger, denominator: PositiveDecimalInteger }, { additionalProperties: false }),
  min_position: Type.Union([Steps, Type.Null()]), max_position: Type.Union([Steps, Type.Null()]),
  min_speed: nullableInteger, max_speed: Type.Union([MotorSpeedSchema, Type.Null()]), max_delta: Type.Union([PositiveInteger, Type.Null()]),
  operation_timeout_ms: Type.Union([PositiveInteger, Type.Null()]),
  capabilities: Type.Object({ motion: disabled, manual_reference: disabled, home: disabled, abort: disabled,
    stop_feedback: disabled, counter: disabled }, { additionalProperties: false }),
}, { additionalProperties: false });
const pumpStep = Type.Object({ delta_steps: Steps, speed_raw: NonNegativeInteger }, { additionalProperties: false });
const cleanFields = { waste_id: Type.String({ format: "uuid" }), intake_duty_u16: Type.Integer({ minimum: 0, maximum: 65535 }),
  dispense_duty_u16: Type.Integer({ minimum: 0, maximum: 65535 }), period_us: PositiveInteger,
  valve_settle_ms: NonNegativeInteger, before_dispense_wait_ms: NonNegativeInteger,
  aspirate: pumpStep, syringe_dispense: pumpStep, water_dispense: pumpStep };
const clean = Type.Object(cleanFields, { additionalProperties: false });
const fieldResource = (max_speed: typeof MotorSpeedSchema) => Type.Intersect([ResourceConfigurationSchema,
  Type.Object({ max_speed, speed_raw: MotorSpeedSchema })]);
const fieldAxis = fieldResource(MotorSpeedSchema);
const fieldPeripheral = fieldResource(NonNegativeInteger);
const fieldResources = Type.Object({
  [DeviceResource.X]: fieldAxis, [DeviceResource.Y]: fieldAxis, [DeviceResource.Z]: fieldAxis, [DeviceResource.Syringe]: fieldAxis,
  [DeviceResource.Water]: fieldPeripheral, [DeviceResource.Uv]: fieldPeripheral, [DeviceResource.Camera]: fieldPeripheral, [DeviceResource.Rack]: fieldPeripheral,
}, { additionalProperties: false });
export const ServiceConfigSchema = Type.Object({
  schema_version: SchemaVersion,
  data: Type.Object({ layout_path: Type.Literal(INITIAL_RUNTIME_PATHS.layout), catalog_path: Type.Literal(INITIAL_RUNTIME_PATHS.catalog),
    inventory_path: Type.Literal(INITIAL_RUNTIME_PATHS.inventory), simulation_snapshot_path: Type.Literal(INITIAL_RUNTIME_PATHS.simulation), simulation_device_id: Uuid, format_version: SchemaVersion }, { additionalProperties: false }),
  serial: Type.Object({ device_instance_id: nullablePath, baud_rate: Type.Literal(115200) }, { additionalProperties: false }),
  devices: Type.Union([
    Type.Object({ basis: Type.Literal(ConfigurationBasis.HistoricalCandidate), hardware_verified: disabled,
      resources: Type.Record(ReferenceResourceSchema, UnverifiedResourceConfigurationSchema) }, { additionalProperties: false }),
    Type.Object({ basis: Type.Literal(ConfigurationBasis.FieldAcceptance), hardware_verified: Type.Literal(true),
      profile_version: Type.Optional(ProtocolVersion), resources: fieldResources }, { additionalProperties: false }),
  ]),
  calibration: Type.Record(PumpSchema, Type.Union([
    Type.Object({ ...CalibrationSchema.properties, basis: Type.Literal(ConfigurationBasis.HistoricalCandidate), hardware_verified: disabled }, { additionalProperties: false }),
    Type.Object({ ...CalibrationSchema.properties, basis: Type.Literal(ConfigurationBasis.FieldAcceptance), hardware_verified: Type.Literal(true) }, { additionalProperties: false }),
  ]), { additionalProperties: false }),
  actions: Type.Object({ syringe_capacity_nl: PositiveDecimalInteger, dropwise_portions: PositiveInteger, dropwise_interval_ms: NonNegativeInteger,
    standalone_clean_route: Type.Optional(Type.Enum(StandaloneCleanRoute)),
    attached_clean_route: Type.Optional(Type.Enum(StandaloneCleanRoute)),
    pre_clean: Type.Object({ ...cleanFields, cycles: PositiveInteger }, { additionalProperties: false }), post_clean: clean, standalone_clean: clean,
    shake: Type.Object({ half_stroke_steps: PositiveInteger, speed_raw: NonNegativeInteger, dwell_ms: NonNegativeInteger }, { additionalProperties: false }) }, { additionalProperties: false }),
  vision: Type.Object({ executable: nullablePath, working_directory: nullablePath, model_directory: nullablePath, args,
    launch_in_mock: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
  media: Type.Object({ artifacts_path: Type.Literal(INITIAL_RUNTIME_PATHS.artifacts), video_encoder: nullablePath, image_sampling: Type.Null(),
    camera_ffmpeg_executable: Type.Optional(nullablePath),
    recording_defaults: Type.Optional(VisionRecordingSchema) }, { additionalProperties: false }),
  timeouts: Type.Object({ service_connect_timeout_ms: PositiveInteger, vision_ready_timeout_ms: PositiveInteger,
    vision_heartbeat_interval_ms: PositiveInteger, vision_heartbeat_timeout_ms: PositiveInteger, vision_final_review_timeout_ms: PositiveInteger,
    mcp_wait_timeout_ms: PositiveInteger, max_client_wait_timeout_ms: PositiveInteger }, { additionalProperties: false }),
  limits: Type.Object({ max_actions: PositiveInteger, max_count: PositiveInteger, max_wait_ms: PositiveInteger, message_bytes: PositiveInteger,
    import_bytes: PositiveInteger, import_records: PositiveInteger, page_default: PositiveInteger, page_max: PositiveInteger,
    ws_frames: PositiveInteger, ws_bytes: PositiveInteger, device_queue: PositiveInteger, request_records: PositiveInteger,
    emergency_records: PositiveInteger, clients: PositiveInteger }, { additionalProperties: false }),
  persistence: Type.Object({ detail_retention_days: PositiveInteger, maintenance_interval_ms: PositiveInteger,
    snapshot_record_count: PositiveInteger, snapshot_interval_ms: PositiveInteger }, { additionalProperties: false }),
  access: Type.Object({ mcp_native_enabled: disabled, vision_native_allowed: disabled, mcp_field_submit_enabled: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
  editors: Type.Object({ xlsx_executable: nullablePath, xlsx_args: args }, { additionalProperties: false }),
}, { additionalProperties: false });
export const ConfigReloadHttpSchema = Type.Object({ service_instance_id: Uuid, request_id: Uuid, expected_config_revision: PositiveInteger }, { additionalProperties: false });
export const ConfigReloadReceiptSchema = Type.Object({ config_revision: PositiveInteger, changed: Type.Boolean() }, { additionalProperties: false });
export type ConfigReloadReceipt = Static<typeof ConfigReloadReceiptSchema>;
export const PublicServiceConfigSchema = Type.Object({
  ...Type.Pick(ServiceConfigSchema, ["schema_version", "devices", "calibration", "actions", "timeouts", "limits", "persistence", "access"]).properties,
  config_revision: PositiveInteger,
  data: Type.Pick(ServiceConfigSchema.properties.data, ["simulation_device_id", "format_version"]),
  serial: Type.Object({ baud_rate: ServiceConfigSchema.properties.serial.properties.baud_rate, device_configured: Type.Boolean() }, { additionalProperties: false }),
  vision: Type.Object({ executable_configured: Type.Boolean(), working_directory_configured: Type.Boolean(), model_directory_configured: Type.Boolean(),
    launch_in_mock: Type.Boolean() }, { additionalProperties: false }),
  media: Type.Object({ video_encoder_configured: Type.Boolean(), recording_defaults: VisionRecordingSchema }, { additionalProperties: false }),
  editors: Type.Object({ xlsx_executable_configured: Type.Boolean() }, { additionalProperties: false }),
}, { additionalProperties: false });
export type PublicServiceConfig = Static<typeof PublicServiceConfigSchema>;

export type UnverifiedResourceConfiguration = Static<typeof UnverifiedResourceConfigurationSchema>;
export type ServiceConfig = Static<typeof ServiceConfigSchema>;
