import type { Layout, SourceBindings } from "../../../contracts/src/layout.js";
import type { LayoutData } from "./layout-data.js";
import type { Translate } from "./locale.js";

type Label = Parameters<Translate>[0];
export type Field = { label: Label; value: string | number; options?: string[]; readonly?: boolean; optional?: boolean; numeric?: boolean; min?: number; max?: number; step?: string };
export type Draft = Partial<Record<Label, string>>;
export type LayoutForm = {
  title: Label; fields: Field[]; existing: boolean;
  before?: Field[]; hint?: Label; validate?(draft: Draft): boolean;
  apply(base: Layout, draft: Draft): Layout;
  read(layout: Layout, draft: Draft): Field[] | undefined;
};
const num = (draft: Draft, label: Label) => Number(draft[label]);
const value = (draft: Draft, label: Label) => draft[label] ?? "";

export function gridFields(layout: Layout): Field[] {
  const { origin, x_vector, y_vector } = layout.source_grid;
  return [{ label: "originX", value: origin.x }, { label: "originY", value: origin.y },
    { label: "vectorXX", value: x_vector.x }, { label: "vectorXY", value: x_vector.y },
    { label: "vectorYX", value: y_vector.x }, { label: "vectorYY", value: y_vector.y }];
}

export function gridForm(layout: Layout): LayoutForm {
  return { title: "editGrid", existing: true, fields: gridFields(layout), read: gridFields,
    apply: (base, d) => ({ ...base, source_grid: { origin: { x: num(d, "originX"), y: num(d, "originY") },
      x_vector: { x: num(d, "vectorXX"), y: num(d, "vectorXY") }, y_vector: { x: num(d, "vectorYX"), y: num(d, "vectorYY") } } }) };
}

const bindingKeys = ["valve_water", "syringe_clean", "water_pump", "uv_pump"] as const satisfies readonly (keyof SourceBindings)[];
export function bindingsForm({ layout, sources }: LayoutData): LayoutForm {
  const options = sources.filter(s => s.active).map(s => s.source_id);
  const fields = (row: Layout) => bindingKeys.map(label => ({ label, value: row.fixed_source_bindings[label], options }));
  return { title: "fixedBindings", existing: true, fields: fields(layout), read: fields,
    apply(base, draft) {
      const bindings = { ...base.fixed_source_bindings };
      for (const key of bindingKeys) bindings[key] = value(draft, key);
      return { ...base, fixed_source_bindings: bindings };
    } };
}

function upsert<T>(rows: T[], original: T | undefined, updated: T) {
  return original ? rows.map(row => row === original ? updated : row) : [...rows, updated];
}

export function targetForm(layout: Layout, tubeId?: number, candidate?: Layout["source_grid"]["origin"]): LayoutForm {
  type Target = Layout["targets"][number];
  const original = layout.targets.find(row => row.tube_id === tubeId);
  const cameras = layout.camera_positions.map(row => row.camera_position_id);
  const fields = (row: Target): Field[] => [
    { label: "tubeId", value: row.tube_id, readonly: !!original, min: 0, step: "1" }, { label: "coordX", value: row.x },
    { label: "coordY", value: row.y }, { label: "depth", value: row.depth_z, min: 0 }, { label: "capacity", value: row.capacity_ml, min: 0 },
    { label: "cameraPosition", value: row.camera_position_id, options: cameras },
  ];
  const fresh = { tube_id: tubeId ?? layout.targets.reduce((max, row) => Math.max(max, row.tube_id), -1) + 1, x: 0, y: 0, depth_z: 0, capacity_ml: 1, camera_position_id: cameras[0] ?? "" };
  return { title: "targetTube", existing: !!original, ...(original && { before: fields(original) }), fields: fields({ ...(original ?? fresh), ...candidate }),
    apply: (base, d) => ({ ...base, targets: upsert(base.targets, original, { tube_id: num(d, "tubeId"), x: num(d, "coordX"),
      y: num(d, "coordY"), depth_z: num(d, "depth"), capacity_ml: num(d, "capacity"), camera_position_id: value(d, "cameraPosition") }) }),
    read: (row, draft) => { const target = row.targets.find(item => item.tube_id === num(draft, "tubeId")); return target && fields(target); } };
}

export function cameraForm(layout: Layout, id?: string): LayoutForm {
  type Camera = Layout["camera_positions"][number];
  const original = layout.camera_positions.find(row => row.camera_position_id === id);
  const cameraId = original?.camera_position_id ?? crypto.randomUUID();
  const fields = (row: Camera): Field[] => [{ label: "cameraPosition", value: row.camera_position_id, readonly: true }, { label: "slidePosition", value: row.position }];
  return { title: "cameraPosition", existing: !!original, fields: fields(original ?? { camera_position_id: cameraId, position: 0 }),
    apply: (base, d) => ({ ...base, camera_positions: upsert(base.camera_positions, original, { camera_position_id: cameraId, position: num(d, "slidePosition") }) }),
    read: row => { const camera = row.camera_positions.find(item => item.camera_position_id === cameraId); return camera && fields(camera); } };
}

export function wasteForm(layout: Layout, id?: string): LayoutForm {
  type Waste = Layout["waste_positions"][number];
  const original = layout.waste_positions.find(row => row.waste_id === id);
  const wasteId = original?.waste_id ?? crypto.randomUUID();
  const fields = (row: Waste): Field[] => [{ label: "wastePosition", value: row.waste_id, readonly: true },
    { label: "coordX", value: row.x }, { label: "coordY", value: row.y }, { label: "depth", value: row.depth_z, min: 0 }];
  return { title: "wastePosition", existing: !!original, fields: fields(original ?? { waste_id: wasteId, x: 0, y: 0, depth_z: 0 }),
    apply: (base, d) => ({ ...base, waste_positions: upsert(base.waste_positions, original, { waste_id: wasteId, x: num(d, "coordX"), y: num(d, "coordY"), depth_z: num(d, "depth") }) }),
    read: row => { const waste = row.waste_positions.find(item => item.waste_id === wasteId); return waste && fields(waste); } };
}
