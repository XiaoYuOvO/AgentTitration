export enum CoordinateUnit {
  LegacyLogic = "legacy_logic",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, SchemaVersion, Uuid } from "./common.js";
import { HoleArraysSchema } from "./layout-fixtures.js";

const point = Type.Object({ x: Type.Number(), y: Type.Number() }, { additionalProperties: false });
const depth = Type.Number({ minimum: 0 });
export const SourceBindingsSchema = Type.Object({
  valve_water: Uuid, syringe_clean: Uuid, water_pump: Uuid, uv_pump: Uuid,
}, { additionalProperties: false });
export const LayoutGeometrySchema = Type.Object({
  schema_version: SchemaVersion, layout_id: Uuid, version: PositiveInteger,
  coordinate_unit: Type.Literal(CoordinateUnit.LegacyLogic),
  hole_arrays: Type.Optional(HoleArraysSchema),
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
  ...LayoutGeometrySchema.properties, fixed_source_bindings: SourceBindingsSchema,
}, { additionalProperties: false });
export type SourceBindings = Static<typeof SourceBindingsSchema>;
export type LayoutGeometry = Static<typeof LayoutGeometrySchema>;
export type Layout = Static<typeof LayoutSchema>;
