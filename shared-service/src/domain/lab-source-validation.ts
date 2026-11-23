import type { Layout } from "../../../contracts/src/layout.js";
import { LabDataSchemaName, type LabDataRow } from "../../../contracts/src/lab-data.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { SourceContainerKind, type SourceContainer } from "../../../contracts/src/sources.js";
import { volumeMlToNl } from "./numeric.js";

export type LabInventory = LabDataRow<LabDataSchemaName.Inventory>;
export function initialSourceInventory(source_id: string) {
  return { source_id, version: 1, knowledge: StateCertainty.Unknown as const, remaining: null, basis: null,
    evidence_ids: [], reserved: { numerator: "0", denominator: "1" } };
}
export function hasInventoryReservation(inventory?: LabInventory): boolean {
  return BigInt(inventory?.reserved.numerator ?? "0") > 0n;
}
function capacityIssue(source: SourceContainer, inventory?: LabInventory): string | null {
  if (source.capacity_ml === null) return null;
  let capacity: bigint;
  try { capacity = volumeMlToNl(source.capacity_ml); }
  catch { return "来源容量必须能精确换算为整数纳升。"; }
  const balance = inventory?.remaining;
  return balance && BigInt(balance.numerator) > capacity * BigInt(balance.denominator) ? "来源容量低于已知库存。" : null;
}
export function sourceReferenceIssue(sources: readonly SourceContainer[], batchIds: ReadonlySet<string>,
  inventories: ReadonlyMap<string, LabInventory>, layout: Layout): { ids: string[]; message: string } | null {
  const grids = new Map<string, string>(), active = new Set<string>();
  for (const source of sources) {
    const id = source.source_id.toLowerCase(), ids = [id];
    if (source.batch_id !== null && !batchIds.has(source.batch_id.toLowerCase())) return { ids, message: "来源引用的批次不存在。" };
    const message = capacityIssue(source, inventories.get(id));
    if (message) return { ids, message };
    if (!source.active) continue;
    active.add(id);
    if (source.kind === SourceContainerKind.Grid) {
      const position = source.grid.x + "/" + source.grid.y, occupant = grids.get(position);
      if (occupant) return { ids: [occupant, id], message: "同一格位有多个活跃来源。" };
      grids.set(position, id);
    }
  }
  for (const bound of Object.values(layout.fixed_source_bindings)) {
    const id = bound.toLowerCase();
    if (!active.has(id)) return { ids: [id], message: "固定入口引用的来源不存在或已停用。" };
  }
  return null;
}
