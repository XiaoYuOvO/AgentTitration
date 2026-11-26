import { LabChangesInputSchema, type LabChange } from "../../../contracts/src/lab-data-changes.js";
import { exportSections, type LabExportDocument } from "../../../contracts/src/lab-data-export.js";
import { catalogSections, type CatalogSection } from "../../../contracts/src/lab-catalog-query.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import type { Layout } from "../../../contracts/src/layout.js";
import type { JsonObject } from "../../../contracts/src/runtime.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { layoutRecordCount } from "./runtime-data-references.js";
import { sameValue } from "./collections.js";
import { conflict, ImportFields, invalidField, rowKey, sameField } from "./lab-import-fields.js";

type Data = LabExportDocument["data"];
const ids = { drugs: "drug_id", batches: "batch_id", sources: "source_id", inventory: "source_id" } satisfies Record<CatalogSection, string>;
const validateChange = createValidator(LabChangesInputSchema.properties.changes.items);
const prefix = "/document/data/";

function fileCount(data: Data) {
  return catalogSections.reduce((sum, section) => sum + (data[section]?.length ?? 0), data.layout ? layoutRecordCount(data.layout) : 0);
}
function checkMeta(base: LabExportDocument, edited: LabExportDocument): void {
  if (base.export_id.toLowerCase() !== edited.export_id.toLowerCase() || !sameValue(base.data_identity, edited.data_identity)) invalidField("/document/data_identity", "导出目录身份与登记原件不符。");
  if (base.scope.length !== edited.scope.length || !base.scope.every(section => edited.scope.includes(section))) invalidField("/document/scope", "导出范围与登记原件不符。");
  for (const section of exportSections) {
    if (Object.hasOwn(edited.data, section) !== base.scope.includes(section)) invalidField(prefix + section, "文件分区与登记范围不符。");
  }
}

export class LabImportDiff {
  readonly fields = new ImportFields();
  readonly changes: LabChange[] = [];
  readonly origins: string[] = [];
  private add(candidate: unknown, path: string) {
    const checked = validateChange(candidate);
    if (!checked.valid) invalidField(path, "合并后的记录结构无效。");
    this.changes.push(checked.value);
    this.origins.push(path);
  }
  explicit(changes: readonly LabChange[], scope?: LabExportDocument["scope"]): void {
    for (const [index, change] of changes.entries()) {
      const path = "/changes/" + index;
      if (scope && !scope.includes(change.section)) invalidField(path, "显式操作超出导出范围。");
      this.changes.push(change);
      this.origins.push(path);
      this.fields.paths.push(path);
    }
  }
  document(base: LabExportDocument, edited: LabExportDocument, live: Data, limit?: number): void {
    checkMeta(base, edited);
    if (limit !== undefined && fileCount(edited.data) > limit) invalidField("/document/data", "导入记录数超过配置上限。");
    for (const section of catalogSections) {
      const rows = edited.data[section];
      if (rows) this.rows(section, base.data[section]!, rows, live[section]!);
    }
    if (edited.data.layout) this.layout(base.data.layout!, edited.data.layout, live.layout!);
  }
  private rows(section: CatalogSection, base: readonly JsonObject[], edited: readonly JsonObject[], live: readonly JsonObject[]): void {
    const key = ids[section], original = new Map(base.map(row => [rowKey(row, key), row])), current = new Map(live.map(row => [rowKey(row, key), row]));
    const seen = new Set<string>();
    for (const [index, row] of edited.entries()) {
      const path = prefix + section + "/" + index, id = rowKey(row, key), before = original.get(id);
      if (!before || seen.has(id)) invalidField(path + "/" + key, "文件行身份缺少基线或重复。");
      seen.add(id);
      if (before.version !== row.version) invalidField(path + "/version", "文件行须保留导出版本。");
      if (sameValue(before, row)) continue;
      this.row(section, row, before, current.get(id), path);
    }
  }
  private row(section: CatalogSection, edited: JsonObject, base: JsonObject, current: JsonObject | undefined, path: string): void {
    if (section === LabDataSchemaName.Inventory) {
      const key = Object.keys(edited).find(key => !sameField(key, base[key]!, edited[key]!));
      if (key) invalidField(path + "/" + key, "库存展示列只读，请使用显式库存操作。");
      return;
    }
    if (!current) conflict(path);
    const start = this.fields.paths.length;
    const { [ids[section]]: id, version, schema_version: _schema, ...value } = this.fields.object(base, edited, current, path);
    if (this.fields.paths.length !== start) this.add({ section, id, expected_version: version, value }, path);
  }
  private layout(base: Layout, edited: Layout, live: Layout): void {
    const path = prefix + LabDataSchemaName.Layout;
    if (edited.layout_id.toLowerCase() !== base.layout_id.toLowerCase() || edited.version !== base.version) invalidField(path, "文件布局须保留导出身份和版本。");
    if (live.layout_id.toLowerCase() !== base.layout_id.toLowerCase()) conflict(path);
    const start = this.fields.paths.length;
    const { targets, camera_positions, waste_positions, ...geometry } = edited;
    const merged = this.fields.object(base, geometry, live, path);
    const { schema_version: _schema, layout_id: id, version, ...rest } = merged;
    const value = { ...(live.hole_arrays && { hole_arrays: live.hole_arrays }), ...rest, targets: this.fields.positions(base.targets, targets, live.targets, "tube_id", path + "/targets"),
      camera_positions: this.fields.positions(base.camera_positions, camera_positions, live.camera_positions, "camera_position_id", path + "/camera_positions"),
      waste_positions: this.fields.positions(base.waste_positions, waste_positions, live.waste_positions, "waste_id", path + "/waste_positions") };
    if (this.fields.paths.length !== start) this.add({ section: LabDataSchemaName.Layout, id, expected_layout_version: version, value }, path);
  }
}
