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
export const HoleCaptureSchema = Type.Object({ hole: HoleSchema, request_id: Uuid, layout_version: PositiveInteger,
  device_id: Uuid, generation: Uuid, reference: Sha256, xy_calibration: Sha256,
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
const pitch = { x_pitch_mm: length, y_pitch_mm: length };
const count = Type.Integer({ minimum: 1, maximum: 64 });
export const HoleArraysSchema = Type.Object({
  platform: Type.Object({ rows: count, columns: count, ...pitch, radius_mm: length }, strict),
  rack: Type.Object({ holes: Type.Integer({ minimum: 1, maximum: 256 }), pitch_mm: length, radius_mm: length }, strict),
  grid_reference: Type.Union([Type.Null(), Type.Object(pitch, strict)]),
  rack_reference: Type.Union([Type.Null(), Type.Object({ tube_id: Type.Integer({ minimum: 0 }), y_units_per_mm: Type.Number() }, strict)]),
}, strict);
export type HoleArrays = Static<typeof HoleArraysSchema>;
export const fieldHoleArrays: HoleArrays = {
  platform: { rows: 7, columns: 3, x_pitch_mm: 30, y_pitch_mm: 30, radius_mm: 13.815 },
  rack: { holes: 15, pitch_mm: 17, radius_mm: 7.5 }, grid_reference: null, rack_reference: null,
};

export function validHoleArrays({ platform, rack, rack_reference }: HoleArrays, tubeIds: ReadonlySet<number>): boolean {
  return (platform.rows === 1 || 2 * platform.radius_mm <= platform.x_pitch_mm)
    && (platform.columns === 1 || 2 * platform.radius_mm <= platform.y_pitch_mm)
    && (rack.holes === 1 || 2 * rack.radius_mm <= rack.pitch_mm)
    && (!rack_reference || (rack_reference.tube_id < rack.holes && tubeIds.has(rack_reference.tube_id) && rack_reference.y_units_per_mm !== 0));
}
type Grid = Layout["source_grid"];
const logic = (value: number) => Number(value.toFixed(6));
export function gridPoint(grid: Grid, x: number, y: number) {
  return { x: logic(grid.origin.x + x * grid.x_vector.x + y * grid.y_vector.x), y: logic(grid.origin.y + x * grid.x_vector.y + y * grid.y_vector.y) };
}
export function candidateGrid(layout: Layout): Grid | undefined {
  const arrays = layout.hole_arrays;
  if (!arrays?.grid_reference) return;
  const scale = (point: Grid["origin"], ratio: number) => ({ x: logic(point.x * ratio), y: logic(point.y * ratio) });
  const { origin, x_vector, y_vector } = layout.source_grid;
  return { origin, x_vector: scale(x_vector, arrays.platform.x_pitch_mm / arrays.grid_reference.x_pitch_mm),
    y_vector: scale(y_vector, arrays.platform.y_pitch_mm / arrays.grid_reference.y_pitch_mm) };
}
export function candidateTube(layout: Layout, tube: number): Grid["origin"] | undefined {
  if (layout.rack_grid) {
    const { anchor_tube_id, origin, hole_vector } = layout.rack_grid;
    const delta = tube - anchor_tube_id;
    return { x: logic(origin.x + delta * hole_vector.x), y: logic(origin.y + delta * hole_vector.y) };
  }
  const arrays = layout.hole_arrays, ref = arrays?.rack_reference;
  if (!ref || !arrays || tube < 0 || tube >= arrays.rack.holes) return;
  const anchor = layout.targets.find(row => row.tube_id === ref.tube_id);
  if (anchor) return { x: anchor.x, y: logic(anchor.y + (tube - ref.tube_id) * arrays.rack.pitch_mm * ref.y_units_per_mm) };
}
export const defaultXyMmPerStep = { X: 120 / 19533, Y: 13.4 / 2000 } as const;
