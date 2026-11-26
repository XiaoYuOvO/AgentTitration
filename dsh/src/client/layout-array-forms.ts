import { candidateGrid, fieldHoleArrays, validHoleArrays, type HoleArrays } from "../../../contracts/src/layout-fixtures.js";
import type { Layout } from "../../../contracts/src/layout.js";
import { gridFields, type Draft, type Field, type LayoutForm } from "./layout-forms.js";

function arrayFields({ hole_arrays = fieldHoleArrays }: Layout): Field[] {
  const { platform, rack } = hole_arrays;
  return [
    { label: "platformRows", value: platform.rows, min: 1, max: 64, step: "1" }, { label: "platformColumns", value: platform.columns, min: 1, max: 64, step: "1" },
    { label: "platformPitchX", value: platform.x_pitch_mm, min: 0 }, { label: "platformPitchY", value: platform.y_pitch_mm, min: 0 },
    { label: "platformRadius", value: platform.radius_mm, min: 0 }, { label: "rackHoles", value: rack.holes, min: 1, max: 256, step: "1" },
    { label: "rackPitch", value: rack.pitch_mm, min: 0 }, { label: "rackRadius", value: rack.radius_mm, min: 0 },
  ];
}
export function arrayForm(layout: Layout): LayoutForm {
  function arrays(d: Draft): HoleArrays {
    return { ...(layout.hole_arrays ?? fieldHoleArrays),
      platform: { rows: Number(d.platformRows), columns: Number(d.platformColumns), x_pitch_mm: Number(d.platformPitchX), y_pitch_mm: Number(d.platformPitchY), radius_mm: Number(d.platformRadius) },
      rack: { holes: Number(d.rackHoles), pitch_mm: Number(d.rackPitch), radius_mm: Number(d.rackRadius) } };
  }
  return { title: "editArrays", fields: arrayFields(layout), existing: !!layout.hole_arrays, read: arrayFields,
    validate: d => arrayFields(layout).every(f => Number(d[f.label]) > 0) && validHoleArrays(arrays(d), new Set(layout.targets.map(row => row.tube_id))),
    apply: (base, d) => ({ ...base, hole_arrays: arrays(d) }) };
}

function referenceFields(layout: Layout): Field[] {
  const { grid_reference: grid, rack_reference: rack } = layout.hole_arrays ?? fieldHoleArrays;
  return [
    { label: "referenceX", value: grid?.x_pitch_mm ?? "", numeric: true, optional: true, min: 0 },
    { label: "referenceY", value: grid?.y_pitch_mm ?? "", numeric: true, optional: true, min: 0 },
    { label: "anchorTube", value: rack?.tube_id ?? "", optional: true, options: ["", ...layout.targets.filter(row => row.tube_id < (layout.hole_arrays ?? fieldHoleArrays).rack.holes).map(row => String(row.tube_id))] },
    { label: "yUnits", value: rack?.y_units_per_mm ?? "", numeric: true, optional: true },
  ];
}
export function referenceForm(layout: Layout): LayoutForm {
  return { title: "referenceTitle", fields: referenceFields(layout), existing: !!layout.hole_arrays, read: referenceFields, hint: "referenceHelp",
    validate: d => ((!d.referenceX && !d.referenceY) || (Number(d.referenceX) > 0 && Number(d.referenceY) > 0))
      && ((!d.anchorTube && !d.yUnits) || (!!d.anchorTube && !!Number(d.yUnits))),
    apply: (base, d) => ({ ...base, hole_arrays: { ...(base.hole_arrays ?? fieldHoleArrays),
      grid_reference: d.referenceX ? { x_pitch_mm: Number(d.referenceX), y_pitch_mm: Number(d.referenceY) } : null,
      rack_reference: d.anchorTube ? { tube_id: Number(d.anchorTube), y_units_per_mm: Number(d.yUnits) } : null } }) };
}
export function applyGridForm(layout: Layout): LayoutForm | undefined {
  const grid = candidateGrid(layout);
  if (!grid || !layout.hole_arrays) return;
  const arrays = layout.hole_arrays;
  const updated = { ...layout, source_grid: grid, hole_arrays: { ...arrays, grid_reference: { x_pitch_mm: arrays.platform.x_pitch_mm, y_pitch_mm: arrays.platform.y_pitch_mm } } };
  return { title: "applyGrid", fields: gridFields(updated).map(field => ({ ...field, readonly: true })), existing: true,
    before: gridFields(layout), apply: () => updated, read: gridFields };
}
