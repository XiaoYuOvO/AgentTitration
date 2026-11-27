import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import type { LabChange } from "../../../contracts/src/lab-data-changes.js";
import { candidateTube } from "../../../contracts/src/layout-fixtures.js";
import type { Layout } from "../../../contracts/src/layout.js";
import { SourceContainerKind, type SourceContainer } from "../../../contracts/src/sources.js";
import type { LayoutData } from "./layout-data.js";
import type { Translate } from "./locale.js";

type Label = Parameters<Translate>[0];
export type Field = { label: Label; value: string | number; options?: string[]; labels?: Map<string, string>; readonly?: boolean;
  groups?: { title: string; values: string[] }[];
  optional?: boolean; numeric?: boolean; min?: number; max?: number; step?: string; maxLength?: number };
export type Draft = Partial<Record<Label, string>>;
export type LayoutForm = {
  title: Label; fields: Field[]; existing: boolean;
  before?: Field[]; hint?: Label; validationError?: Label; validate?(draft: Draft): boolean;
  changes?(draft: Draft): LabChange[];
  apply(base: Layout, draft: Draft): Layout;
  read(layout: Layout, draft: Draft): Field[] | undefined;
};
const num = (draft: Draft, label: Label) => Number(draft[label]);
const value = (draft: Draft, label: Label) => draft[label] ?? "";
const usage = (layout: Layout): NonNullable<Layout["fixture_use"]> => layout.fixture_use ?? { liquids: [], waste: null, tube_notes: [] };
const sameHole = (hole: { x: number; y: number } | null | undefined, x: number, y: number) => hole?.x === x && hole.y === y;

export function bindingsForm({ layout, sources, sourceNames }: LayoutData, unassigned: string): LayoutForm {
  const options = ["", ...sources.filter(s => s.kind === SourceContainerKind.Fixed && s.active).map(s => s.source_id.toLowerCase())];
  const labels = new Map(sourceNames);
  labels.set("", unassigned);
  const fields = (row: Layout): Field[] => [{ label: "cleaningSource", value: row.fixed_source_bindings.syringe_clean?.toLowerCase() ?? "",
    options, labels, optional: true }];
  return { title: "fixedWater", existing: true, fields: fields(layout), read: fields,
    apply: (base, d) => ({ ...base, fixed_source_bindings: { ...base.fixed_source_bindings, syringe_clean: value(d, "cleaningSource") || null } }) };
}

function sourceChange(row: SourceContainer, active: boolean): LabChange {
  const { source_id, version, schema_version: _schema, ...fields } = row;
  return { section: LabDataSchemaName.Sources, id: source_id, expected_version: version, value: { ...fields, active } };
}

export function platformForm(data: LayoutData, x: number, y: number, t: Translate): LayoutForm {
  const { layout, sources, batches, batchNames, sourceNames } = data;
  const current = sources.find(row => row.active && sameHole(row.grid, x, y));
  const sourceId = crypto.randomUUID();
  const movable = sources.filter(row => row.kind === SourceContainerKind.Grid && row.active && row !== current);
  const existing = new Map(movable.map(row => ["source/" + row.source_id.toLowerCase(), row]));
  const currentId = current ? "source/" + current.source_id.toLowerCase() : "";
  const batchKeys = new Map(batches.map(b => ["batch/" + b.batch_id.toLowerCase(), b.batch_id]));
  const options = ["", ...(current ? [currentId] : []), ...existing.keys(), ...batchKeys.keys()];
  const labels = new Map([["", t("emptyHole")]]);
  if (current) labels.set(currentId, sourceNames.get(current.source_id.toLowerCase()) ?? t("unknown"));
  for (const [key, row] of existing) labels.set(key, sourceNames.get(row.source_id.toLowerCase()) ?? t("unknown"));
  for (const [key, id] of batchKeys) labels.set(key, batchNames.get(id.toLowerCase()) ?? t("unknown"));
  const groups = [{ title: t("moveSource"), values: [...existing.keys()] }, { title: t("newHoleSource"), values: [...batchKeys.keys()] }];
  const yesNo = new Map([["yes", t("yes")], ["no", t("no")]]);
  const fields = (row: Layout, selection: string): Field[] => [
    { label: "x", value: x, readonly: true }, { label: "y", value: y, readonly: true },
    { label: "reagent", value: selection, options, labels, groups, optional: true },
    { label: "surfaceMm", value: usage(row).liquids.find(item => sameHole(item, x, y))?.surface_mm ?? "", numeric: true, optional: true },
    { label: "wastePosition", value: sameHole(usage(row).waste, x, y) ? "yes" : "no", options: ["no", "yes"], labels: yesNo },
    { label: "dispenseDepth", value: row.waste_positions.find(w => data.wasteIds.has(w.waste_id.toLowerCase()))?.depth_z ?? "", numeric: true, optional: true, min: 0 },
  ];
  return { title: "editPosition", fields: fields(layout, currentId), existing: true, validationError: "holeUseError",
    validate: d => (d.wastePosition !== "yes" || (!d.reagent && value(d, "dispenseDepth").trim() !== "" && num(d, "dispenseDepth") >= 0))
      && (!d.reagent || (value(d, "surfaceMm").trim() !== "" && Number.isFinite(num(d, "surfaceMm")))),
    changes(d) {
      const selected = value(d, "reagent");
      if (currentId === selected) return [];
      const changes = current ? [sourceChange(current, false)] : [];
      const moved = existing.get(selected);
      if (moved?.kind === SourceContainerKind.Grid) changes.push(sourceChange({ ...moved, grid: { x, y } }, true));
      else if (selected) changes.push({ section: LabDataSchemaName.Sources, id: sourceId, expected_version: 0,
        value: { kind: SourceContainerKind.Grid, batch_id: batchKeys.get(selected)!, active: true, capacity_ml: null, grid: { x, y } } });
      return changes;
    },
    apply(base, d) {
      const previous = usage(base);
      const selected = value(d, "reagent");
      const id = selected === currentId ? current?.source_id ?? "" : existing.get(selected)?.source_id ?? sourceId;
      const liquids = previous.liquids.filter(row => !sameHole(row, x, y) && row.source_id.toLowerCase() !== id.toLowerCase());
      if (selected) liquids.push({ x, y, source_id: id, surface_mm: num(d, "surfaceMm") });
      const waste = d.wastePosition === "yes" ? { x, y } : sameHole(previous.waste, x, y) ? null : previous.waste;
      const waste_positions = d.wastePosition === "yes"
        ? base.waste_positions.map(row => data.wasteIds.has(row.waste_id.toLowerCase()) ? { ...row, depth_z: num(d, "dispenseDepth") } : row)
        : base.waste_positions;
      return { ...base, fixture_use: { ...previous, liquids, waste }, waste_positions };
    },
    read: (row, draft) => fields(row, value(draft, "reagent")) };
}

export function targetForm(layout: Layout, tubeId: number): LayoutForm | undefined {
  type Target = Layout["targets"][number];
  const original = layout.targets.find(row => row.tube_id === tubeId);
  const point = candidateTube(layout, tubeId) ?? original;
  if (!point) return;
  const camera = layout.camera_positions[0];
  const cameraId = camera?.camera_position_id ?? crypto.randomUUID();
  const fields = (row: Target, note: string): Field[] => [
    { label: "tubeId", value: row.tube_id, readonly: true }, { label: "coordX", value: row.x, readonly: true },
    { label: "coordY", value: row.y, readonly: true }, { label: "dispenseDepth", value: row.depth_z, min: 0 },
    { label: "capacity", value: row.capacity_ml, min: 0.000001 }, { label: "notes", value: note, optional: true, maxLength: 256 },
  ];
  const note = (base: Layout) => usage(base).tube_notes.find(row => row.tube_id === tubeId)?.note ?? "";
  const target = { tube_id: tubeId, x: point.x, y: point.y, depth_z: original?.depth_z ?? 0,
    capacity_ml: original?.capacity_ml ?? 1, camera_position_id: cameraId };
  return { title: "targetTube", existing: !!original, ...(original && { before: fields(original, note(layout)) }), fields: fields(target, note(layout)),
    apply(base, d) {
      const previous = usage(base);
      const tube_notes = previous.tube_notes.filter(row => row.tube_id !== tubeId);
      if (value(d, "notes").trim()) tube_notes.push({ tube_id: tubeId, note: value(d, "notes").trim() });
      return { ...base, fixture_use: { ...previous, tube_notes }, targets: [...base.targets.filter(row => row.tube_id !== tubeId),
        { ...target, depth_z: num(d, "dispenseDepth"), capacity_ml: num(d, "capacity") }],
        camera_positions: camera ? base.camera_positions : [{ camera_position_id: cameraId, position: 0 }] };
    },
    read: row => { const saved = row.targets.find(item => item.tube_id === tubeId); return saved && fields(saved, note(row)); } };
}
