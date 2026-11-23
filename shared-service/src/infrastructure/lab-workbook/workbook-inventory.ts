import { LabDataSchemaName } from "../../../../contracts/src/lab-data.js";
import type { LabExportDocument } from "../../../../contracts/src/lab-data-export.js";
import { nominalMlDisplay } from "../../domain/numeric.js";
import { WorkbookIssue, type CellLocations, type WorkbookRow } from "./workbook-rows.js";

type Inventory = NonNullable<LabExportDocument["data"]["inventory"]>[number];

function readStockVersion(row: WorkbookRow, path: string, original?: Inventory) {
  const version = row.value("version", path + "/version");
  if (original && version !== original.version) row.fail("version", path + "/version", "库存行须保留导出版本。");
  const display = { knowledge: original?.knowledge ?? null, reserved_ml: original ? nominalMlDisplay(original.reserved) : null,
    remaining_ml: original?.remaining ? nominalMlDisplay(original.remaining) : null };
  for (const [field, expected] of Object.entries(display)) {
    if (row.value(field, path + "/" + field) !== expected) row.fail(field, path + "/" + field, "库存展示值与基线不符。");
  }
  return version;
}

function adjustment(row: WorkbookRow, path: string, original: Inventory | undefined) {
  const action = row.value("action", path + "/action"), volume_ml = row.value("volume_ml", path + "/volume_ml");
  const observation = row.value("reason", path + "/observation"), new_batch = row.value("new_batch", path + "/new_batch");
  const expected_source_version = row.value("expected_source_version", path + "/expected_source_version");
  if (action === LabDataSchemaName.ReplaceBatch) return { action, volume_ml, observation, new_batch, expected_source_version };
  if (new_batch !== null) row.fail("new_batch", path + "/new_batch", "仅更换批次可指定新批次。");
  if (expected_source_version !== null) row.fail("expected_source_version", path + "/expected_source_version", "仅更换批次可指定预期来源版本。");
  if (action === LabDataSchemaName.Count || action === LabDataSchemaName.Replenish) return { action, volume_ml, observation };
  if (action !== "keep" || !original) row.fail("action", path + "/action", "应选择有效的库存操作，保留库存需要导出基线。");
  if (volume_ml !== null) row.fail("volume_ml", path + "/volume_ml", "保留库存时调整量应为空。");
  if (observation !== null) row.fail("reason", path + "/observation", "保留库存时调整原因应为空。");
  return null;
}

export function inventoryRows(rows: WorkbookRow[], base: LabExportDocument | undefined, changes: unknown[], locations: CellLocations) {
  const originals = new Map(base?.data.inventory?.map(record => [record.source_id.toLowerCase(), record]));
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    const path = "/document/data/inventory/" + index;
    const id = row.value("source_id", path + "/source_id");
    if (typeof id !== "string" || seen.has(id.toLowerCase())) throw new WorkbookIssue("库存来源身份无效或重复。", path + "/source_id", row.address("source_id"));
    const key = id.toLowerCase(), original = originals.get(key);
    seen.add(key);
    if (base && !original) row.fail("source_id", path + "/source_id", "库存行缺少导出基线。");
    const version = readStockVersion(row, path, original);
    const op = "/changes/" + changes.length, edit = adjustment(row, op, original);
    if (!edit) continue;
    row.bind(locations, op, { action: "action", source_id: "source_id", expected_inventory_version: "version",
      volume_ml: "volume_ml", observation: "reason", new_batch: "new_batch", expected_source_version: "expected_source_version" });
    changes.push({ section: LabDataSchemaName.Inventory, source_id: key, expected_inventory_version: version, ...edit });
  }
}
