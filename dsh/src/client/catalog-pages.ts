import { responseBody, type LabRemote } from "./response.js";
import { checkCatalog } from "./catalog-validation.js";
import type { Static, TSchema } from "@sinclair/typebox";
import { CatalogPageSchema } from "../../../contracts/src/lab-catalog-query.js";
import { LabQuerySection } from "../lab-data/inputs.js";
import type { PanelQuery } from "agent-titration/panel-types";
import type { Translate } from "./locale.js";

const drugPage = CatalogPageSchema.anyOf[0];
const batchPage = CatalogPageSchema.anyOf[1];
const sourcePage = CatalogPageSchema.anyOf[2];
const inventoryPage = CatalogPageSchema.anyOf[3];
export type SourcePage = Static<typeof sourcePage>;
export type InventoryRow = Static<typeof inventoryPage>["items"][number];
export type DrugPage = Static<typeof drugPage>;
export type BatchPage = Static<typeof batchPage>;

function paging(cursor: string | undefined) { return { limit: 50, ...(cursor !== undefined && { cursor }) }; }

async function readPage<S extends TSchema>(schema: S, query: PanelQuery, lab: LabRemote, t: Translate) {
  const body = responseBody(await lab.query(query), t);
  const data = body.data;
  if (!checkCatalog(schema, data)) throw new Error(t("invalid"));
  return { page: data, instance: body.service_instance_id };
}

export function readDrugs(lab: LabRemote, cursor: string | undefined, t: Translate) {
  return readPage(drugPage, { section: LabQuerySection.Drugs, ...paging(cursor) }, lab, t);
}

export function readBatches(lab: LabRemote, cursor: string | undefined, t: Translate) {
  return readPage(batchPage, { section: LabQuerySection.Batches, ...paging(cursor) }, lab, t);
}

export function readSources(lab: LabRemote, cursor: string | undefined, t: Translate) {
  return readPage(sourcePage, { section: LabQuerySection.Sources, ...paging(cursor) }, lab, t);
}

function matchingRow<T extends { source_id: string }>(result: { instance: string; page: { items: T[] } }, id: string, instance: string, t: Translate): T {
  if (result.instance !== instance) throw new Error(t("instanceChanged"));
  const [row] = result.page.items;
  if (result.page.items.length !== 1 || row?.source_id.toLowerCase() !== id.toLowerCase()) throw new Error(t("invalid"));
  return row;
}

export async function readStockDetail(lab: LabRemote, id: string, instance: string, t: Translate) {
  const [source, inventory] = await Promise.all([
    readPage(sourcePage, { section: LabQuerySection.Sources, id }, lab, t),
    readPage(inventoryPage, { section: LabQuerySection.Inventory, id }, lab, t),
  ]);
  return { source: matchingRow(source, id, instance, t), inventory: matchingRow(inventory, id, instance, t) };
}
export type StockDetail = Awaited<ReturnType<typeof readStockDetail>>;
