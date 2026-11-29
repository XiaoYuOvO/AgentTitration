import { ReferenceKind } from "./device-results.js";
import { Board, CapabilityResourceSchema } from "./device.js";
import { DeviceMode } from "./simulation.js";
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveDecimalInteger, PositiveInteger, SchemaVersion, Sha256, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { Identifier, ProtocolVersion, PumpSchema, ReferenceResourceSchema, Steps } from "./device.js";
import { LayoutGeometrySchema, SourceBindingsSchema } from "./layout.js";
import { CalibrationSchema } from "./simulation.js";
import { SourceContainerSchema } from "./sources.js";
import { ActionType } from "./plan.js";

export enum AxisDirection { Positive = 1, Negative = -1 }
export enum StandaloneCleanRoute { SyringeOnly = "syringe_only" }
export enum FieldFirmwareVersion { AtField1 = "at-field.1" }

const fields = {
  direction: Type.Enum(AxisDirection),
  logic_to_steps: Type.Object({ numerator: PositiveDecimalInteger, denominator: PositiveDecimalInteger }, { additionalProperties: false }),
  min_position: Steps, max_position: Steps, max_delta: PositiveInteger,
  min_speed: NonNegativeInteger, max_speed: NonNegativeInteger, speed_raw: NonNegativeInteger,
  operation_timeout_ms: PositiveInteger,
  ref_kind: Type.Union([Type.Literal(ReferenceKind.None), Type.Literal(ReferenceKind.Manual)]),
  home_group: Type.Union([Identifier, Type.Null()]),
  capabilities: Type.Object({
    motion: Type.Boolean(), manual_reference: Type.Boolean(), home: Type.Boolean(),
    abort: Type.Boolean(), stop_feedback: Type.Boolean(), counter: Type.Boolean(),
  }, { additionalProperties: false }),
};
export const ResourceConfigurationSchema = Type.Union([
  Type.Object({
    ...fields, board: Type.Literal(Board.B1),
    channels: Type.Array(Type.Integer({ minimum: 0, maximum: 3 }), { minItems: 1, maxItems: 2, uniqueItems: true }),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, board: Type.Literal(Board.B2),
    channels: Type.Array(Type.Integer({ minimum: 0, maximum: 4 }), { minItems: 1, maxItems: 2, uniqueItems: true }),
  }, { additionalProperties: false }),
]);
export type ResourceConfiguration = Static<typeof ResourceConfigurationSchema>;

const pumpStep = Type.Object({ delta_steps: Steps, speed_raw: NonNegativeInteger }, { additionalProperties: false });
export const CleanStrategyConfigurationSchema = Type.Object({
  waste_id: Uuid, intake_us: NonNegativeInteger, dispense_us: NonNegativeInteger,
  valve_settle_ms: NonNegativeInteger, before_dispense_wait_ms: NonNegativeInteger,
  aspirate: pumpStep, syringe_dispense: pumpStep, water_dispense: pumpStep,
}, { additionalProperties: false });
export const SimulationActionsSchema = Type.Object({
  water_uses_cleaning: Type.Optional(Type.Literal(true)),
  water_pre_clean_in_action: Type.Optional(Type.Literal(true)),
  transfer_valve: Type.Optional(Type.Object({ intake_us: Type.Integer({ minimum: 500, maximum: 2500 }),
    dispense_us: Type.Integer({ minimum: 500, maximum: 2500 }), settle_ms: Type.Integer({ minimum: 0, maximum: 60000 }) }, { additionalProperties: false })),
  needle_transfer_valve: Type.Optional(Type.Object({ output_us: Type.Integer({ minimum: 500, maximum: 2500 }),
    settle_ms: Type.Integer({ minimum: 0, maximum: 60000 }) }, { additionalProperties: false })),
  syringe_capacity_nl: PositiveDecimalInteger,
  dropwise_portions: PositiveInteger, dropwise_interval_ms: NonNegativeInteger,
  pre_clean: Type.Object({ ...CleanStrategyConfigurationSchema.properties, cycles: PositiveInteger }, { additionalProperties: false }),
  standalone_clean_route: Type.Optional(Type.Enum(StandaloneCleanRoute)),
  attached_clean_route: Type.Optional(Type.Enum(StandaloneCleanRoute)),
  post_clean: CleanStrategyConfigurationSchema, standalone_clean: CleanStrategyConfigurationSchema,
  shake: Type.Object({
    half_stroke_steps: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
    speed_raw: NonNegativeInteger, dwell_ms: NonNegativeInteger,
  }, { additionalProperties: false }),
  vision_final_review_timeout_ms: PositiveInteger,
}, { additionalProperties: false });
export type CleanStrategyConfiguration = Static<typeof CleanStrategyConfigurationSchema>;
export type SimulationActions = Static<typeof SimulationActionsSchema>;

export const ZGeometrySchema = Type.Object({
  bottom_tip_mm: Type.Union([Type.Number(), Type.Null()]),
  bottom_reference_steps: Type.Optional(Type.Integer({ minimum: 0, maximum: 2147483647 })),
  lateral_max_steps: Type.Integer({ minimum: 0, maximum: 2147483647 }),
}, { additionalProperties: false });
export type ZGeometry = Static<typeof ZGeometrySchema>;
const identityFields = {
  schema_version: SchemaVersion,
  profile_id: Uuid, profile_version: ProtocolVersion, config_id: Uuid, config_version: PositiveInteger,
  layout: LayoutGeometrySchema, sources: Type.Array(SourceContainerSchema),
  calibrations: Type.Record(PumpSchema, CalibrationSchema, { additionalProperties: false }),
  actions: SimulationActionsSchema, bindings: SourceBindingsSchema,
  resource_profiles: Type.Record(ReferenceResourceSchema, ResourceConfigurationSchema, { additionalProperties: false }),
  content_hash: Sha256, calibration_base_hash: Type.Optional(Sha256),
  z_geometry: Type.Optional(ZGeometrySchema), z_mm_per_step: Type.Optional(Type.Number({ exclusiveMinimum: 0 })),
  xy_mm_per_step: Type.Optional(Type.Object({ X: Type.Number({ exclusiveMinimum: 0 }), Y: Type.Number({ exclusiveMinimum: 0 }) }, { additionalProperties: false })),
};
const attachedAcceptance = Type.Object({
  evidence_sha256: Sha256, source_id: Uuid, depth_z: Type.Number({ exclusiveMinimum: 0 }),
  target_tube: NonNegativeInteger, max_volume_nl: PositiveDecimalInteger, max_post_clean_count: NonNegativeInteger,
}, { additionalProperties: false });
export const SimulationSnapshotSchema = Type.Union([
  Type.Object({ ...identityFields, device_mode: Type.Literal(DeviceMode.Simulated), hardware_verified: Type.Literal(false) }, { additionalProperties: false }),
  Type.Object({ ...identityFields, device_mode: Type.Literal(DeviceMode.PicoField), hardware_verified: Type.Literal(true),
    instance_id: Type.String({ minLength: 1 }), device_id: Uuid, firmware_version: Type.Literal(FieldFirmwareVersion.AtField1),
    acceptance: Type.Partial(Type.Record(CapabilityResourceSchema, Sha256)),
    standalone_clean_acceptance: Type.Optional(Type.Object({
      evidence_sha256: Sha256, cycles: PositiveInteger,
    }, { additionalProperties: false })),
    attached_clean_acceptance: Type.Optional(Type.Object({
      [ActionType.Add]: Type.Optional(attachedAcceptance), [ActionType.Dropwise]: Type.Optional(attachedAcceptance),
    }, { additionalProperties: false })) }, { additionalProperties: false }),
]);
export type SimulationSnapshot = DeepReadonly<Static<typeof SimulationSnapshotSchema>>;
