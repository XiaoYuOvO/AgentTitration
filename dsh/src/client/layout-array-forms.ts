import { fieldHoleArrays, validHoleArrays, type HoleArrays } from "../../../contracts/src/layout-fixtures.js";
import type { Layout } from "../../../contracts/src/layout.js";
import { type Draft, type Field, type LayoutForm } from "./layout-forms.js";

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
      platform: { ...layout.hole_arrays?.platform, rows: Number(d.platformRows), columns: Number(d.platformColumns), x_pitch_mm: Number(d.platformPitchX), y_pitch_mm: Number(d.platformPitchY), radius_mm: Number(d.platformRadius) },
      rack: { ...layout.hole_arrays?.rack, holes: Number(d.rackHoles), pitch_mm: Number(d.rackPitch), radius_mm: Number(d.rackRadius) } };
  }
  return { title: "editArrays", fields: arrayFields(layout), existing: !!layout.hole_arrays, read: arrayFields,
    validate: d => arrayFields(layout).every(f => Number(d[f.label]) > 0) && validHoleArrays(arrays(d)),
    apply: (base, d) => ({ ...base, hole_arrays: arrays(d) }) };
}
