import { Type, type Static } from "@sinclair/typebox";
import type { Layout } from "./layout.js";
import { NonNegativeInteger, PositiveInteger, Uuid, Sha256 } from "./common.js";
import { Steps } from "./device.js";

const strict = { additionalProperties: false };
const point = Type.Object({ x: Type.Number(), y: Type.Number() }, strict);
export enum HoleFixture { Platform = "platform", Rack = "rack" }
export const HoleSchema = Type.Union([
  Type.Object({ fixture: Type.Literal(HoleFixture.Platform), row: NonNegativeInteger, column: NonNegativeInteger }, strict),
  Type.Object({ fixture: Type.Literal(HoleFixture.Rack), column: NonNegativeInteger }, strict),
]);
export type FixtureHole = Static<typeof HoleSchema>;
export enum GeometryReason {
  Overlap = "overlap", PulseCollision = "pulse_collision", RowPitch = "row_pitch", ColumnPitch = "column_pitch",
  Angle = "angle", TolerancesMissing = "tolerances_missing", CheckHoleMissing = "check_hole_missing", CheckDeviation = "check_deviation",
}
export enum GeometryUnit { Millimetres = "mm", Degrees = "deg" }
export const GeometryIssueSchema = Type.Object({
  reason: Type.Enum(GeometryReason), fixture: Type.Enum(HoleFixture), holes: Type.Array(HoleSchema),
  message: Type.String(), remedy: Type.String(), value: Type.Optional(Type.Number()), minimum: Type.Optional(Type.Number()),
  maximum: Type.Optional(Type.Number()), unit: Type.Optional(Type.Enum(GeometryUnit)),
}, strict);
export type GeometryIssue = Static<typeof GeometryIssueSchema>;
export const HoleCaptureSchema = Type.Object({ hole: HoleSchema, request_id: Uuid, layout_version: PositiveInteger,
  device_id: Uuid, generation: Uuid, reference: Sha256, xy_calibration: Sha256,
  x_revision: NonNegativeInteger, y_revision: NonNegativeInteger,
  steps: Type.Object({ x: Steps, y: Steps }, strict), mm: point }, strict);
export type HoleCapture = Static<typeof HoleCaptureSchema>;
const registered = Type.Object({ samples: Type.Array(HoleCaptureSchema, { minItems: 1, maxItems: 64 }),
  deviations: Type.Array(Type.Object({ hole: HoleSchema, error_mm: Type.Number({ minimum: 0 }) }, strict)),
  pitch_mm: point }, strict);
export const HoleCenterCalibrationSchema = Type.Object({
  platform: Type.Optional(registered), rack: Type.Optional(registered),
}, strict);
export const RackGridSchema = Type.Object({ anchor_tube_id: NonNegativeInteger, origin: point, hole_vector: point }, strict);
const length = Type.Number({ exclusiveMinimum: 0 });
export const HoleTolerancesSchema = Type.Object({
  pitch_mm: Type.Number({ minimum: 0 }), center_mm: Type.Number({ minimum: 0 }),
  angle_deg: Type.Optional(Type.Number({ minimum: 0, exclusiveMaximum: 90 })),
}, strict);
export type HoleTolerances = Static<typeof HoleTolerancesSchema>;
const tolerances = Type.Optional(HoleTolerancesSchema);
const pitch = { x_pitch_mm: length, y_pitch_mm: length };
const count = Type.Integer({ minimum: 1, maximum: 64 });
export const HoleArraysSchema = Type.Object({
  platform: Type.Object({ rows: count, columns: count, ...pitch, radius_mm: length, tolerances }, strict),
  rack: Type.Object({ holes: Type.Integer({ minimum: 1, maximum: 256 }), pitch_mm: length, radius_mm: length, tolerances }, strict),
}, strict);
export type HoleArrays = Static<typeof HoleArraysSchema>;
export const fieldHoleArrays: HoleArrays = {
  platform: { rows: 7, columns: 3, x_pitch_mm: 30, y_pitch_mm: 30, radius_mm: 13.815 },
  rack: { holes: 15, pitch_mm: 17, radius_mm: 7.5 },
};

export function validHoleArrays({ platform, rack }: HoleArrays): boolean {
  return (platform.rows === 1 || 2 * platform.radius_mm <= platform.x_pitch_mm)
    && (platform.columns === 1 || 2 * platform.radius_mm <= platform.y_pitch_mm)
    && (rack.holes === 1 || 2 * rack.radius_mm <= rack.pitch_mm);
}
type Grid = Layout["source_grid"];
const logic = (value: number) => Number(value.toFixed(6));
export function gridPoint(grid: Grid, x: number, y: number) {
  return { x: logic(grid.origin.x + x * grid.x_vector.x + y * grid.y_vector.x), y: logic(grid.origin.y + x * grid.x_vector.y + y * grid.y_vector.y) };
}
export function candidateTube(layout: Pick<Layout, "hole_arrays" | "rack_grid">, tube: number): Grid["origin"] | undefined {
  if (!layout.rack_grid || tube < 0 || tube >= (layout.hole_arrays ?? fieldHoleArrays).rack.holes) return;
  const { anchor_tube_id, origin, hole_vector } = layout.rack_grid;
  const delta = tube - anchor_tube_id;
  return { x: logic(origin.x + delta * hole_vector.x), y: logic(origin.y + delta * hole_vector.y) };
}
export const defaultXyMmPerStep = { X: 120 / 19533, Y: 13.4 / 2000 } as const;
