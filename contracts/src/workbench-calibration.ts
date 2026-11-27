import { FieldDispositionViewSchema } from "./calibration-disposition.js";
import { Type, type Static } from "@sinclair/typebox";
import { CalibrationAxis, CalibrationPairSchema } from "./calibration-fit.js";
import { NonNegativeInteger, PositiveInteger, Uuid } from "./common.js";
import { ReferenceKind, CounterSource } from "./device-results.js";
import { ZGeometrySchema } from "./simulation-snapshot.js";
import { DeviceResource, HomeSearchGeometrySchema, Steps } from "./device.js";
import { response } from "./service-http.js";
import { DeviceMode } from "./simulation.js";

export enum CalibrationOperation { Disposition = "calibration_disposition", Settings = "calibration_settings", Save = "calibration_save", Publish = "calibration_publish", Move = "calibration_move", Reconnect = "calibration_reconnect", HoleCapture = "calibration_hole_capture" }
export enum ValveSetting { Intake = "intake", Dispense = "dispense" }
export enum CalibrationBlockerKind {
  TaskOccupied = "task_occupied", CalibrationInProgress = "calibration_in_progress", DeviceUnavailable = "device_unavailable",
  DeviceCommunication = "device_communication", StorageUnavailable = "storage_unavailable", SendRestricted = "send_restricted",
  MotionInProgress = "motion_in_progress", ControlInProgress = "control_in_progress", UnresolvedEffects = "unresolved_effects",
  DeviceMode = "device_mode", CalibrationPublicationUncertain = "calibration_publication_uncertain",
}
const calibrationBlocker = Type.Object({ kind: Type.Enum(CalibrationBlockerKind), detail: Type.Union([Type.String({ minLength: 1 }), Type.Null()]) },
  { additionalProperties: false });
export type CalibrationBlocker = Static<typeof calibrationBlocker>;
const closed = { additionalProperties: false };
const pairs = Type.Array(CalibrationPairSchema, { maxItems: 1000 });
export const CalibrationAxisRecordSchema = Type.Object({
  saved_revision: NonNegativeInteger, published_revision: NonNegativeInteger, pairs, published_pairs: pairs,
  coefficient: Type.Union([Type.Number({ exclusiveMinimum: 0 }), Type.Null()]),
}, closed);
export const CalibrationAxesSchema = Type.Record(Type.Enum(CalibrationAxis), CalibrationAxisRecordSchema, closed);
export const HomeAxisSchema = Type.Union([Type.Literal(CalibrationAxis.X), Type.Literal(CalibrationAxis.Y), Type.Literal(CalibrationAxis.Z)]);
const axisPosition = Type.Object({
  absolute_steps: Type.Union([Steps, Type.Null()]), board_steps: Type.Union([Steps, Type.Null()]),
  reference: Type.Union([Type.Enum(ReferenceKind), Type.Null()]), counter_source: Type.Enum(CounterSource),
}, closed);
export const CalibrationGeometrySchema = Type.Object({ revision: NonNegativeInteger, ...ZGeometrySchema.properties }, closed);
export enum CalibrationBoardRead { Current = "1" }
export const CalibrationReadQuerySchema = Type.Object({ read_board: Type.Optional(Type.Enum(CalibrationBoardRead)) }, closed);
const recoveredMove = Type.Object({ request_id: Uuid, executed_steps: Steps }, closed);
export type RecoveredCalibrationMove = Static<typeof recoveredMove>;
export const WorkbenchCalibrationViewSchema = Type.Object({
  mode: Type.Enum(DeviceMode), device_id: Uuid, device_state_version: PositiveInteger, busy: Type.Boolean(), axes: CalibrationAxesSchema,
  home_profiles: Type.Optional(Type.Array(Type.Object({
    axis: Type.Union([Type.Literal(DeviceResource.X), Type.Literal(DeviceResource.Y), Type.Literal(DeviceResource.Z)]), profile_version: PositiveInteger,
    board_min: Type.Union([Steps, Type.Null()]), board_max: Type.Union([Steps, Type.Null()]),
    working_min: Steps, working_max: Steps, speed_raw: NonNegativeInteger, timeout_ms: PositiveInteger,
    home_search: Type.Union([HomeSearchGeometrySchema, Type.Null()]),
  }, closed), { maxItems: 3 })),
  blocker: Type.Optional(Type.Union([calibrationBlocker, Type.Null()])),
  can_reconnect: Type.Optional(Type.Boolean()),
  recovered_move: Type.Optional(recoveredMove), disposition: Type.Optional(FieldDispositionViewSchema),
  x_right_board_steps: Type.Optional(Steps),
  position_read_error: Type.Optional(Type.String({ minLength: 1 })),
  current_z_max_steps: Type.Optional(Steps), geometry: CalibrationGeometrySchema, positions: Type.Record(Type.Enum(CalibrationAxis), axisPosition, closed),
}, closed);
export type WorkbenchCalibrationView = Static<typeof WorkbenchCalibrationViewSchema>;
export const FieldDispositionResponseSchema = response(Type.Union([FieldDispositionViewSchema, Type.Null()]));
export const WorkbenchCalibrationResponseSchema = response(WorkbenchCalibrationViewSchema);
const revision = { axis: Type.Enum(CalibrationAxis), expected_revision: NonNegativeInteger };
export const CalibrationSaveSchema = Type.Object({ ...revision, pairs: Type.Array(CalibrationPairSchema, { minItems: 1, maxItems: 1000 }) }, closed);
export const CalibrationPublishSchema = Type.Object(revision, closed);
export const CalibrationSettingsSchema = Type.Object({ expected_revision: NonNegativeInteger,
  bottom_tip_mm: ZGeometrySchema.properties.bottom_tip_mm, lateral_max_steps: ZGeometrySchema.properties.lateral_max_steps,
  confirmed_bottom_steps: Type.Optional(Steps) }, closed);
export type CalibrationSettings = Static<typeof CalibrationSettingsSchema>;
const version = { expected_device_state_version: PositiveInteger };
export const CalibrationMoveSchema = Type.Union([
  Type.Object({ ...version, axis: Type.Enum(CalibrationAxis), pulses: Type.Integer({ ...Steps, not: { const: 0 } }), speed_raw: PositiveInteger,
    clearance_confirmed: Type.Optional(Type.Literal(true)) }, closed),
  Type.Object({ ...version, valve: Type.Enum(ValveSetting) }, closed),
  Type.Object({ ...version, home: HomeAxisSchema }, closed),
  Type.Object({ ...version, confirm_syringe_zero: Type.Literal(true) }, closed),
]);
export type CalibrationSave = Static<typeof CalibrationSaveSchema>;
export type CalibrationPublish = Static<typeof CalibrationPublishSchema>;
export type CalibrationMove = Static<typeof CalibrationMoveSchema>;
const identity = { service_instance_id: Uuid, request_id: Uuid };
export const CalibrationReconnectSchema = Type.Object({ ...version, confirmed_stopped: Type.Literal(true) }, closed);
export const CalibrationReconnectHttpSchema = Type.Object({ ...identity, ...CalibrationReconnectSchema.properties }, closed);
export type CalibrationReconnect = Static<typeof CalibrationReconnectSchema>;
export type CalibrationReconnectReceipt = { device_state_version: number; recovered_move?: RecoveredCalibrationMove };
export const CalibrationSaveHttpSchema = Type.Object({ ...identity, ...CalibrationSaveSchema.properties }, closed);
export const CalibrationPublishHttpSchema = Type.Object({ ...identity, ...CalibrationPublishSchema.properties }, closed);
export const CalibrationSettingsHttpSchema = Type.Object({ ...identity, ...CalibrationSettingsSchema.properties }, closed);
export const CalibrationMoveHttpSchema = Type.Union([
  Type.Object({ ...identity, ...CalibrationMoveSchema.anyOf[0].properties }, closed),
  Type.Object({ ...identity, ...CalibrationMoveSchema.anyOf[1].properties }, closed),
  Type.Object({ ...identity, ...CalibrationMoveSchema.anyOf[2].properties }, closed),
  Type.Object({ ...identity, ...CalibrationMoveSchema.anyOf[3].properties }, closed),
]);
export type CalibrationMoveReceipt = { homed?: Static<typeof HomeAxisSchema> | CalibrationAxis.Syringe; executed_steps: number | null; pulse_width_us: number | null; device_state_version: number };
