export enum CoordinateUnit {
  LegacyLogic = "legacy_logic",
  Millimetre = "mm",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, SchemaVersion, Uuid } from "./common.js";
import { HoleArraysSchema, HoleCenterCalibrationSchema, RackGridSchema } from "./layout-fixtures.js";

const point = Type.Object({ x: Type.Number(), y: Type.Number() }, { additionalProperties: false });
const depth = Type.Number({ minimum: 0 });
const sourceBinding = Type.Union([Uuid, Type.Null()]);
export const SourceBindingsSchema = Type.Object({
  valve_water: Uuid, syringe_clean: Uuid, water_pump: Uuid, uv_pump: Uuid,
}, { additionalProperties: false });
const LayoutSourceBindingsSchema = Type.Object({
  valve_water: sourceBinding, syringe_clean: sourceBinding, water_pump: sourceBinding, uv_pump: sourceBinding,
}, { additionalProperties: false });
export const UNASSIGNED_SOURCE_ID = "00000000-0000-0000-0000-000000000000";
const gridHole = { x: NonNegativeInteger, y: NonNegativeInteger };
const fixtureUse = Type.Object({
  liquids: Type.Array(Type.Object({ ...gridHole, source_id: Uuid, surface_mm: Type.Number() }, { additionalProperties: false })),
  waste: Type.Union([Type.Object(gridHole, { additionalProperties: false }), Type.Null()]),
  tube_notes: Type.Array(Type.Object({ tube_id: NonNegativeInteger, note: Type.String({ maxLength: 256 }) }, { additionalProperties: false })),
}, { additionalProperties: false });
export const LayoutGeometrySchema = Type.Object({
  schema_version: SchemaVersion, layout_id: Uuid, version: PositiveInteger,
  coordinate_unit: Type.Enum(CoordinateUnit),
  hole_arrays: Type.Optional(HoleArraysSchema), fixture_use: Type.Optional(fixtureUse),
  rack_grid: Type.Optional(RackGridSchema), hole_center_calibration: Type.Optional(HoleCenterCalibrationSchema),
  source_grid: Type.Object({ origin: point, x_vector: point, y_vector: point }, { additionalProperties: false }),
  targets: Type.Array(Type.Object({
    tube_id: NonNegativeInteger, x: Type.Number(), y: Type.Number(), depth_z: depth,
    capacity_ml: Type.Number({ exclusiveMinimum: 0 }), camera_position_id: Uuid,
  }, { additionalProperties: false })),
  camera_positions: Type.Array(Type.Object({
    camera_position_id: Uuid, position: Type.Number(),
  }, { additionalProperties: false })),
  waste_positions: Type.Array(Type.Object({
    waste_id: Uuid, x: Type.Number(), y: Type.Number(), depth_z: depth,
  }, { additionalProperties: false })),
}, { additionalProperties: false });
export const LayoutSchema = Type.Object({
  ...LayoutGeometrySchema.properties, fixed_source_bindings: LayoutSourceBindingsSchema,
}, { additionalProperties: false });
export type SourceBindings = Static<typeof SourceBindingsSchema>;
export type LayoutGeometry = Static<typeof LayoutGeometrySchema>;
export type Layout = Static<typeof LayoutSchema>;

export function snapshotSourceBindings(bindings: Layout["fixed_source_bindings"]): SourceBindings {
  return {
    valve_water: bindings.valve_water ?? UNASSIGNED_SOURCE_ID,
    syringe_clean: bindings.syringe_clean ?? UNASSIGNED_SOURCE_ID,
    water_pump: bindings.water_pump ?? UNASSIGNED_SOURCE_ID,
    uv_pump: bindings.uv_pump ?? UNASSIGNED_SOURCE_ID,
  };
}
