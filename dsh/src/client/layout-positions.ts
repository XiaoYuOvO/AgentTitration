import { SourceContainerKind } from "../../../contracts/src/sources.js";
import type { LayoutData } from "./layout-data.js";
import type { Translate } from "./locale.js";

export enum PositionKind { Source = "sources", Target = "targetTube", Waste = "wastePosition", Camera = "cameraPosition" }
type Label = Parameters<Translate>[0];
type Value = string | number | null;
type Point = { x: number; y: number };
export function displayCoordinate(value: number) { return Number(value.toFixed(6)).toString(); }
export type Location = { kind: PositionKind; id: string; point?: Point; fields: (readonly [Label, Value])[] };

export function positions({ layout, sources }: LayoutData, t: Translate): Location[] {
  const { origin, x_vector, y_vector } = layout.source_grid;
  const locations: Location[] = sources.map(row => {
    const fields: Location["fields"] = [["kind", t(row.kind)], ["batchId", row.batch_id], ["capacity", row.capacity_ml], ["active", t(row.active ? "yes" : "no")]];
    const source = { kind: PositionKind.Source, id: row.source_id, fields };
    if (row.kind === SourceContainerKind.Fixed) return source;
    const { x, y } = row.grid;
    fields.push(["x", x], ["y", y]);
    return { ...source, point: { x: origin.x + x * x_vector.x + y * y_vector.x, y: origin.y + x * x_vector.y + y * y_vector.y } };
  });
  for (const row of layout.targets) locations.push({ kind: PositionKind.Target, id: String(row.tube_id), point: { x: row.x, y: row.y },
    fields: [["depth", row.depth_z], ["capacity", row.capacity_ml], ["cameraPosition", row.camera_position_id]] });
  for (const row of layout.waste_positions) locations.push({ kind: PositionKind.Waste, id: row.waste_id, point: { x: row.x, y: row.y }, fields: [["depth", row.depth_z]] });
  for (const row of layout.camera_positions) locations.push({ kind: PositionKind.Camera, id: row.camera_position_id, fields: [["slidePosition", row.position]] });
  return locations;
}

export function locationKey(place: Location) { return [place.kind, place.id].join("/"); }
