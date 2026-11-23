import { responseBody, type LabRemote } from "./response.js";
import { checkCatalog } from "./catalog-validation.js";
import type { Static, TSchema } from "@sinclair/typebox";
import { CatalogPageSchema } from "../../../contracts/src/lab-catalog-query.js";
import { LabQuerySection } from "../lab-data/inputs.js";
import type { PanelQuery } from "agent-titration/panel-types";
import type { Translate } from "./locale.js";

const drugPage = CatalogPageSchema.anyOf[0];
const batchPage = CatalogPageSchema.anyOf[1];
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
